import type { TitleSummary } from '@nexus/shared';
import { del, enc } from '../lib/api';
import { useT, fmtDate } from '../lib/i18n';
import { navigate, query } from '../lib/router';
import { toast, useData, useSession } from '../lib/store';
import { ErrorBox, Icon, Link, Poster } from '../components/ui';

type Summary = TitleSummary & { availability?: string };
const LISTS = ['trending', 'popular', 'top_rated', 'latest', 'upcoming', 'new_episodes', 'anime', 'arabic'] as const;

export function BrowsePage({ search, library }: { search: string; library?: boolean }) {
  return library ? <Library search={search} /> : <Browse search={search} />;
}

function Browse({ search }: { search: string }) {
  const t = useT();
  const q = query(search);
  const list = (q.get('list') ?? 'trending') as (typeof LISTS)[number];
  const kind = q.get('kind') ?? '';
  const genre = q.get('genre') ?? '';
  const page = Number(q.get('page') ?? 1);
  const { data: genres } = useData<Array<{ id: string; name: { ar: string; en: string } }>>('/api/genres');
  const params = new URLSearchParams({ page: String(page) });
  if (kind) params.set('kind', kind);
  if (genre) params.set('genre', genre);
  const { data, error, loading, reload } = useData<{ items: Summary[]; stale: boolean; emptyReason?: string }>(`/api/rows/${list}?${params}`);
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(search);
    if (v) n.set(k, v);
    else n.delete(k);
    if (k !== 'page') n.delete('page');
    navigate(`/browse?${n}`);
  };
  const labels: Record<(typeof LISTS)[number], string> = {
    trending: t('رائج', 'Trending'),
    popular: t('شائع', 'Popular'),
    top_rated: t('الأعلى تقييمًا', 'Top rated'),
    latest: t('الأحدث', 'Latest'),
    upcoming: t('قريبًا', 'Upcoming'),
    new_episodes: t('حلقات جديدة', 'New episodes'),
    anime: t('أنمي', 'Anime'),
    arabic: t('عربي', 'Arabic'),
  };
  return (
    <>
      <h1 className="h1">{t('استكشف', 'Browse')}</h1>
      <div className="tabs">
        {LISTS.map((l) => (
          <button key={l} className={`tab ${l === list ? 'active' : ''}`} onClick={() => set('list', l)}>{labels[l]}</button>
        ))}
      </div>
      <div className="row-flex" style={{ marginBottom: 18 }}>
        <select className="select" style={{ width: 'auto' }} value={kind} onChange={(e) => set('kind', e.target.value)} aria-label={t('النوع', 'Type')}>
          <option value="">{t('كل الأنواع', 'All types')}</option>
          <option value="movie">{t('أفلام', 'Movies')}</option>
          <option value="series">{t('مسلسلات', 'Series')}</option>
          <option value="anime">{t('أنمي', 'Anime')}</option>
        </select>
        <select className="select" style={{ width: 'auto' }} value={genre} onChange={(e) => set('genre', e.target.value)} aria-label={t('التصنيف', 'Genre')}>
          <option value="">{t('كل التصنيفات', 'All genres')}</option>
          {genres?.map((g) => <option key={g.id} value={g.id}>{t.l(g.name)}</option>)}
        </select>
        {data?.stale && <span className="pill amber">{t('بيانات مؤقتة', 'Cached data')}</span>}
      </div>
      {error && <ErrorBox error={error} retry={reload} />}
      {loading && !data ? <div className="skeleton" style={{ height: 300 }} /> : null}
      {data && data.items.length === 0 && <div className="empty"><div className="big">🎞️</div>{data.emptyReason === 'unconfigured' ? t('هذه القائمة تحتاج مزوّد بيانات (مثل TMDB).', 'This list needs a metadata provider (e.g. TMDB).') : t('لا توجد نتائج.', 'No results.')}</div>}
      <div className="poster-grid">{data?.items.map((it) => <Poster key={it.id} item={it} />)}</div>
      {data && data.items.length >= 20 && (
        <div className="row-flex" style={{ justifyContent: 'center', marginTop: 24 }}>
          {page > 1 && <button className="btn" onClick={() => set('page', String(page - 1))}>{t('السابق', 'Previous')}</button>}
          <button className="btn" onClick={() => set('page', String(page + 1))}>{t('التالي', 'Next')}</button>
        </div>
      )}
    </>
  );
}

interface HistoryRow { id: number; titleId: string; season: number; episode: number; completed: boolean; watchedAt: string; snapshot: Summary | null; partyId: string | null }

function Library({ search }: { search: string }) {
  const t = useT();
  const { prefs } = useSession();
  const tab = query(search).get('tab') ?? 'watchlist';
  const isHistory = tab === 'history';
  const lib = useData<Array<{ titleId: string; title: Summary | null }>>(isHistory ? null : `/api/library/${tab}`);
  const hist = useData<HistoryRow[]>(isHistory ? '/api/history' : null);
  const tabs: Array<[string, string]> = [
    ['watchlist', t('قائمة المشاهدة', 'Watchlist')],
    ['favorite', t('المفضلة', 'Favourites')],
    ['follow', t('أتابعه', 'Following')],
    ['history', t('سجل المشاهدة', 'History')],
    ['hidden', t('المخفي', 'Hidden')],
  ];
  return (
    <>
      <h1 className="h1">{t('مكتبتي', 'My library')}</h1>
      <p className="sub small">{t('خاصة بك وحدك — لا يراها المشرفون ولا الأصدقاء.', 'Private to you — not visible to admins or friends.')}</p>
      <div className="tabs">
        {tabs.map(([k, label]) => <button key={k} className={`tab ${k === tab ? 'active' : ''}`} onClick={() => navigate(`/library?tab=${k}`)}>{label}</button>)}
      </div>
      {!isHistory && (
        <>
          {lib.data?.length === 0 && <div className="empty"><div className="big">📭</div>{t('القائمة فارغة.', 'This list is empty.')}</div>}
          <div className="poster-grid">{lib.data?.filter((x) => x.title).map((x) => <Poster key={x.titleId} item={x.title!} />)}</div>
        </>
      )}
      {isHistory && (
        <>
          {prefs && !prefs.privacy.historyEnabled && <div className="notice warn" style={{ marginBottom: 14 }}>{t('حفظ السجل متوقف من إعدادات الخصوصية.', 'History saving is turned off in privacy settings.')}</div>}
          <div className="row-flex" style={{ marginBottom: 14 }}>
            <span className="spacer" />
            <button className="btn sm danger" onClick={async () => { if (!confirm(t('حذف كل السجل؟', 'Delete all history?'))) return; await del('/api/history', { includeProgress: false }); hist.reload(); toast(t('تم الحذف', 'Deleted'), 'ok'); }}>
              <Icon name="trash" /> {t('مسح السجل', 'Clear history')}
            </button>
          </div>
          {hist.data?.length === 0 && <div className="empty">{t('لا يوجد سجل.', 'No history.')}</div>}
          <div className="grid" style={{ gap: 8 }}>
            {hist.data?.map((h) => (
              <div key={h.id} className="card row-flex" style={{ padding: 10 }}>
                {h.snapshot?.images.poster && <img src={h.snapshot.images.poster} alt="" width={40} height={60} style={{ borderRadius: 6, objectFit: 'cover' }} />}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Link to={`/title/${enc(h.titleId)}`}><b>{h.snapshot?.title ?? h.titleId}</b></Link>
                  <div className="tiny dim">
                    {h.episode ? `S${h.season}E${h.episode} · ` : ''}
                    {fmtDate(h.watchedAt, t.locale, prefs?.timezone ?? 'Asia/Riyadh')} {h.completed ? '· ✓' : ''} {h.partyId ? `· ${t('جلسة جماعية', 'party')}` : ''}
                  </div>
                </div>
                <button className="btn sm icon ghost" aria-label={t('حذف', 'Delete')} onClick={async () => { await del(`/api/history/${h.id}`); hist.reload(); }}><Icon name="x" /></button>
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}
