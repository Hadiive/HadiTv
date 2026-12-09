import type { TeamRef, TitleSummary } from '@nexus/shared';
import { del, enc } from '../lib/api';
import { useT } from '../lib/i18n';
import { navigate, query } from '../lib/router';
import { useData } from '../lib/store';
import { SearchBox } from '../components/SearchBox';
import { ErrorBox, Link, Poster } from '../components/ui';

type Summary = TitleSummary & { availability?: string };

export function SearchPage({ search }: { search: string }) {
  const t = useT();
  const q = query(search).get('q') ?? '';
  const kind = query(search).get('kind') ?? '';
  const { data, error, loading } = useData<{ titles: Summary[]; teams?: TeamRef[]; corrected?: string | null }>(q.trim().length >= 1 ? `/api/search?q=${enc(q)}${kind ? `&kind=${kind}` : ''}` : null);
  const recent = useData<Array<{ query: string }> | string[]>(q ? null : '/api/search/recent');
  const recentList = (recent.data ?? []).map((r) => (typeof r === 'string' ? r : r.query));

  return (
    <>
      <h1 className="h1">{t('البحث', 'Search')}</h1>
      <div style={{ maxWidth: 640, marginBottom: 20 }}>
        <SearchBox initial={q} autoFocus />
      </div>
      {!q && (
        <>
          {recentList.length > 0 && (
            <div className="card" style={{ maxWidth: 640 }}>
              <div className="row-flex" style={{ marginBottom: 10 }}>
                <b>{t('عمليات البحث الأخيرة', 'Recent searches')}</b>
                <span className="spacer" />
                <button className="btn sm ghost" onClick={async () => { await del('/api/search/recent'); recent.reload(); }}>{t('مسح', 'Clear')}</button>
              </div>
              <div className="chips">{recentList.map((r) => <button key={r} className="chip" onClick={() => navigate(`/search?q=${enc(r)}`)}>{r}</button>)}</div>
            </div>
          )}
          <p className="hint">{t('البحث يدعم العربية والإنجليزية ويتحمّل الأخطاء الإملائية (مثال: "سنتل" أو "sintl").', 'Search understands Arabic and English and tolerates typos (e.g. "sintl").')}</p>
        </>
      )}
      {error && <ErrorBox error={error} />}
      {loading && !data && <div className="skeleton" style={{ height: 240 }} />}
      {data && q && (
        <>
          {data.corrected && <p className="muted">{t('هل تقصد', 'Did you mean')} <a href="#" onClick={(e) => { e.preventDefault(); navigate(`/search?q=${enc(data.corrected!)}`); }} style={{ color: 'var(--cyan)' }}>{data.corrected}</a>?</p>}
          <div className="tabs">
            {[['', t('الكل', 'All')], ['movie', t('أفلام', 'Movies')], ['series', t('مسلسلات', 'Series')], ['anime', t('أنمي', 'Anime')]].map(([k, l]) => (
              <button key={k} className={`tab ${kind === k ? 'active' : ''}`} onClick={() => navigate(`/search?q=${enc(q)}${k ? `&kind=${k}` : ''}`)}>{l}</button>
            ))}
          </div>
          {data.teams && data.teams.length > 0 && (
            <div className="chips" style={{ marginBottom: 18 }}>
              {data.teams.map((tm) => (
                <Link key={tm.id} to={`/football?team=${enc(tm.id)}`} className="chip">{tm.crest && <img src={tm.crest} alt="" width={18} height={18} />} {tm.name}</Link>
              ))}
            </div>
          )}
          {data.titles.length === 0 ? <div className="empty"><div className="big">🔍</div>{t('لا توجد نتائج.', 'No results.')}</div> : <div className="poster-grid">{data.titles.map((it) => <Poster key={it.id} item={it} />)}</div>}
        </>
      )}
    </>
  );
}
