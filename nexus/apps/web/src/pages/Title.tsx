import { useState } from 'react';
import type { Episode, StreamSource, TitleDetail, TitleSummary } from '@nexus/shared';
import { del, enc, post, put } from '../lib/api';
import { openExternal } from '../lib/env';
import { fmtDuration, useT } from '../lib/i18n';
import { navigate } from '../lib/router';
import { toast, useData } from '../lib/store';
import { availabilityLabel, DemoTag, ErrorBox, Icon, Link, Poster, Rail } from '../components/ui';

type Summary = TitleSummary & { availability?: string };
interface TitleResp {
  title: TitleDetail & { similar: Summary[] };
  state: { watchlist: boolean; favorite: boolean; hidden: boolean; follow: boolean; notify: boolean; rating: number | null };
  progress: Array<{ season: number; episode: number; position: number; duration: number; completed: boolean; updatedAt: string }>;
}
interface SourcesResp { availability: string; sources: StreamSource[]; watchProviders: TitleDetail['watchProviders']; providerErrors: number }

export function TitlePage({ id }: { id: string }) {
  const t = useT();
  const { data, error, reload, setData } = useData<TitleResp>(`/api/titles/${enc(id)}`);
  const src = useData<SourcesResp>(`/api/titles/${enc(id)}/sources`);
  const [season, setSeason] = useState<number | null>(null);

  if (error && !data) return <ErrorBox error={error} retry={reload} />;
  if (!data) return <div className="skeleton" style={{ height: 480 }} />;
  const d = data.title;
  const st = data.state;
  const latest = [...data.progress].sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt))[0];
  const resume = latest && !latest.completed && latest.position > 30 ? latest : null;
  const playable = src.data?.availability === 'playable';
  const activeSeason = season ?? d.seasons?.find((s) => s.season > 0)?.season ?? d.seasons?.[0]?.season ?? null;

  const toggleList = async (list: 'watchlist' | 'favorite' | 'follow' | 'hidden') => {
    const on = st[list];
    if (on) await del(`/api/library/${list}/${enc(id)}`);
    else await post(`/api/library/${list}/${enc(id)}`);
    setData({ ...data, state: { ...st, [list]: !on } });
  };
  const rate = async (r: number | null) => {
    await put(`/api/titles/${enc(id)}/rating`, { rating: r });
    setData({ ...data, state: { ...st, rating: r } });
  };
  const playUrl = (s?: number, e?: number) => `/watch/${enc(id)}${s != null && e != null && (s || e) ? `?s=${s}&e=${e}` : ''}`;

  return (
    <>
      <div className="title-hero">
        <div className="bg" style={{ backgroundImage: `url("${d.images.backdrop ?? d.images.poster ?? ''}")` }} />
        <div className="title-body">
          <div className="poster-img">{d.images.poster && <img src={d.images.poster} alt="" />}</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="row-flex">
              {d.demo && <DemoTag />}
              {src.data && <span className={`pill ${playable ? 'green' : src.data.availability === 'external' ? 'cyan' : ''}`}>{availabilityLabel(src.data.availability, t)}</span>}
            </div>
            <h1>{d.title}</h1>
            <div className="title-meta">
              {d.year && <span>{d.year}</span>}
              {d.runtime ? <span>{d.runtime} {t('دقيقة', 'min')}</span> : null}
              {d.rating ? <span>★ {d.rating.toFixed(1)}</span> : null}
              {d.genres.slice(0, 4).map((g) => <span key={g} className="pill">{g}</span>)}
            </div>
            {d.tagline && <p className="muted" style={{ fontStyle: 'italic' }}>{d.tagline}</p>}
            <div className="row-flex">
              {playable && (
                <Link to={resume ? playUrl(resume.season, resume.episode) : playUrl()} className="btn white lg">
                  <Icon name="play" /> {resume ? `${t('استكمال', 'Resume')} ${fmtDuration(resume.position)}` : t('تشغيل', 'Play')}
                </Link>
              )}
              {playable && <button className="btn lg" onClick={() => navigate(`/parties/new?title=${enc(id)}`)}><Icon name="party" /> {t('شاهد مع الأصدقاء', 'Watch together')}</button>}
              <button className={`btn icon lg ${st.watchlist ? 'on' : ''}`} onClick={() => void toggleList('watchlist')} aria-pressed={st.watchlist} title={t('قائمة المشاهدة', 'Watchlist')} data-testid="watchlist-toggle">
                <Icon name={st.watchlist ? 'check' : 'plus'} />
              </button>
              <button className={`btn icon lg ${st.favorite ? 'on' : ''}`} onClick={() => void toggleList('favorite')} aria-pressed={st.favorite} title={t('المفضلة', 'Favourite')}><Icon name="heart" /></button>
              {d.kind !== 'movie' && <button className={`btn lg ${st.follow ? 'on' : ''}`} onClick={() => void toggleList('follow')}>{st.follow ? t('تتابعه ✓', 'Following ✓') : t('تابع الحلقات الجديدة', 'Follow new episodes')}</button>}
              {d.trailer?.site === 'youtube' && <button className="btn lg" onClick={() => void openExternal(`https://www.youtube.com/watch?v=${d.trailer!.key}`)}><Icon name="external" /> {t('الإعلان', 'Trailer')}</button>}
            </div>
          </div>
        </div>
      </div>

      <div className="grid title-grid">
        <div>
          <p className="overview">{d.overview || t('لا يوجد وصف.', 'No overview available.')}</p>
          <div className="row-flex" style={{ margin: '10px 0 24px' }}>
            <span className="small muted">{t('تقييمك:', 'Your rating:')}</span>
            <div className="stars" role="radiogroup" aria-label={t('تقييمك', 'Your rating')}>
              {[2, 4, 6, 8, 10].map((v) => (
                <button key={v} className={(st.rating ?? 0) >= v ? 'on' : ''} onClick={() => void rate(st.rating === v ? null : v)} aria-label={`${v / 2}/5`}>★</button>
              ))}
            </div>
            <span className="spacer" />
            <button className="btn sm ghost" onClick={() => void toggleList('hidden').then(() => toast(st.hidden ? t('أُعيد للاقتراحات', 'Shown again') : t('لن يظهر في الاقتراحات', 'Hidden from recommendations')))}>
              <Icon name={st.hidden ? 'eye' : 'eyeoff'} /> {st.hidden ? t('إظهار', 'Unhide') : t('لست مهتمًا', 'Not interested')}
            </button>
          </div>

          {d.seasons && d.seasons.length > 0 && activeSeason != null && (
            <section className="section">
              <div className="section-head">
                <h2>{t('الحلقات', 'Episodes')}</h2>
                <span className="spacer" />
                <select className="select" style={{ width: 'auto' }} value={activeSeason} onChange={(e) => setSeason(Number(e.target.value))}>
                  {d.seasons.map((s) => <option key={s.season} value={s.season}>{s.name}</option>)}
                </select>
              </div>
              <Episodes id={id} season={activeSeason} playable={playable} />
            </section>
          )}

          {d.cast.length > 0 && (
            <Rail title={t('طاقم التمثيل', 'Cast')}>
              <div className="cast">
                {d.cast.slice(0, 16).map((c) => (
                  <div key={c.name + c.character} className="cast-item">
                    <div className="ph">{c.photo ? <img src={c.photo} alt="" loading="lazy" /> : c.name.charAt(0)}</div>
                    <div style={{ fontWeight: 600 }}>{c.name}</div>
                    <div className="dim">{c.character}</div>
                  </div>
                ))}
              </div>
            </Rail>
          )}
        </div>
        <aside>
          <SourcesCard id={id} data={src.data} loading={src.loading} />
          <div className="card" style={{ marginTop: 16 }}>
            <dl className="kv">
              {d.originalTitle && d.originalTitle !== d.title && <><dt>{t('العنوان الأصلي', 'Original title')}</dt><dd>{d.originalTitle}</dd></>}
              {d.directors.length > 0 && <><dt>{t('إخراج', 'Director')}</dt><dd>{d.directors.join('، ')}</dd></>}
              {d.status && <><dt>{t('الحالة', 'Status')}</dt><dd>{d.status}</dd></>}
              {d.language && <><dt>{t('اللغة', 'Language')}</dt><dd>{d.language}</dd></>}
            </dl>
          </div>
        </aside>
      </div>

      {d.similar.length > 0 && (
        <Rail title={t('أعمال مشابهة', 'More like this')}>
          <div className="rail">{d.similar.map((s) => <Poster key={s.id} item={s} />)}</div>
        </Rail>
      )}
      {d.attribution.length > 0 && <div className="attribution">{d.attribution.map((a) => <div key={a}>{a}</div>)}</div>}
    </>
  );
}

function Episodes({ id, season, playable }: { id: string; season: number; playable: boolean }) {
  const t = useT();
  const { data } = useData<Array<Episode & { progress: { position: number; duration: number; completed: boolean } | null }>>(`/api/titles/${enc(id)}/season/${season}`);
  if (!data) return <div className="skeleton" style={{ height: 200 }} />;
  return (
    <div className="episodes">
      {data.map((e) => (
        <div key={e.episode} className="episode" role="button" tabIndex={0} onClick={() => playable && navigate(`/watch/${enc(id)}?s=${e.season}&e=${e.episode}`)} onKeyDown={(ev) => ev.key === 'Enter' && playable && navigate(`/watch/${enc(id)}?s=${e.season}&e=${e.episode}`)}>
          <div className="thumb">
            {e.still && <img src={e.still} alt="" loading="lazy" />}
            {e.progress && e.progress.duration > 0 && <div className="progress-bar"><i style={{ width: `${e.progress.completed ? 100 : (e.progress.position / e.progress.duration) * 100}%` }} /></div>}
          </div>
          <div style={{ minWidth: 0 }}>
            <b>{e.episode}. {e.title}</b> {e.progress?.completed && <span className="pill green">✓</span>}
            {e.overview && <p className="small muted" style={{ margin: '4px 0 0', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{e.overview}</p>}
            <div className="tiny dim">{e.runtime ? `${e.runtime} ${t('د', 'min')}` : ''} {e.airDate ?? ''}</div>
          </div>
          {playable && <span className="btn sm icon"><Icon name="play" /></span>}
        </div>
      ))}
    </div>
  );
}

function SourcesCard({ id, data, loading }: { id: string; data: SourcesResp | null; loading: boolean }) {
  const t = useT();
  if (loading && !data) return <div className="skeleton" style={{ height: 120 }} />;
  if (!data) return null;
  return (
    <div className="card">
      <h3>{t('أين أشاهده؟', 'Where to watch')}</h3>
      {data.sources.length === 0 && !data.watchProviders?.offers.length && (
        <p className="small muted" style={{ lineHeight: 1.7 }}>
          {t('لا يوجد مصدر مصرّح به لهذا العمل حاليًا. يمكنك إضافة مصادرك الشخصية من الإعدادات، أو متابعة العمل لتصلك تنبيه عند توفره.', 'No authorised source for this title right now. You can add your personal sources in Settings, or follow it to get notified when it becomes available.')}
        </p>
      )}
      {data.sources.map((s) => (
        <div key={s.id} className="setting" style={{ padding: '8px 0' }}>
          <div className="txt">
            <b style={{ fontSize: 13.5 }}>{s.label}</b>
            <small>{[s.license, s.personal ? t('حسابك الشخصي', 'your personal account') : null, s.externalOnly ? t('يحتاج مشغّل خارجي', 'needs an external player') : null].filter(Boolean).join(' · ')}</small>
          </div>
          {s.externalOnly ? (
            s.externalUrl ? <button className="btn sm" onClick={() => void openExternal(s.externalUrl!)}><Icon name="external" /></button> : <span className="pill">{t('غير مدعوم', 'Unsupported')}</span>
          ) : (
            <Link to={`/watch/${enc(id)}?src=${enc(s.id)}`} className="btn sm"><Icon name="play" /></Link>
          )}
        </div>
      ))}
      {data.watchProviders && data.watchProviders.offers.length > 0 && (
        <>
          <div className="label" style={{ marginTop: 10 }}>{t(`منصات رسمية في ${data.watchProviders.region}`, `Official platforms in ${data.watchProviders.region}`)}</div>
          <div className="chips">
            {data.watchProviders.offers.map((o) => (
              <span key={o.provider + o.type} className="chip" title={o.type}>
                {o.logo && <img src={o.logo} alt="" width={20} height={20} style={{ borderRadius: 4 }} />} {o.provider}
              </span>
            ))}
          </div>
          <p className="tiny dim" style={{ marginTop: 8 }}>{data.watchProviders.attribution}</p>
        </>
      )}
      {data.providerErrors > 0 && <p className="tiny dim">{t('بعض المزوّدين لم يستجيبوا.', 'Some providers did not respond.')}</p>}
    </div>
  );
}
