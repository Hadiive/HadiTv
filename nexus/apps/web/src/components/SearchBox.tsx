import { useEffect, useRef, useState } from 'react';
import { get, enc } from '../lib/api';
import { useT } from '../lib/i18n';
import { navigate } from '../lib/router';
import { Icon } from './ui';

interface Suggestion {
  id: string;
  title: string;
  year?: number;
  kind: string;
  poster?: string | null;
}

/** Instant suggestions (Arabic/English, typo tolerant on the server). */
export function SearchBox({ initial = '', autoFocus = false }: { initial?: string; autoFocus?: boolean }) {
  const t = useT();
  const [q, setQ] = useState(initial);
  const [items, setItems] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [idx, setIdx] = useState(-1);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => setQ(initial), [initial]);

  useEffect(() => {
    if (q.trim().length < 2) {
      setItems([]);
      return;
    }
    const c = new AbortController();
    const tm = setTimeout(() => {
      get<Suggestion[]>(`/api/search/suggest?q=${enc(q.trim())}`, c.signal)
        .then((r) => {
          setItems(r);
          setIdx(-1);
        })
        .catch(() => undefined);
    }, 160);
    return () => {
      clearTimeout(tm);
      c.abort();
    };
  }, [q]);

  useEffect(() => {
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const submit = () => {
    setOpen(false);
    if (idx >= 0 && items[idx]) navigate(`/title/${enc(items[idx].id)}`);
    else if (q.trim()) navigate(`/search?q=${enc(q.trim())}`);
  };

  return (
    <div className="search-box" ref={box}>
      <Icon name="search" />
      <input
        className="input"
        type="search"
        value={q}
        autoFocus={autoFocus}
        placeholder={t('ابحث عن فيلم، مسلسل، فريق…', 'Search movies, series, teams…')}
        aria-label={t('بحث', 'Search')}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setIdx((i) => Math.min(items.length - 1, i + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setIdx((i) => Math.max(-1, i - 1));
          } else if (e.key === 'Enter') submit();
          else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {open && items.length > 0 && (
        <div className="suggest" role="listbox">
          {items.map((s, i) => (
            <a
              key={s.id}
              href={`/title/${enc(s.id)}`}
              className={i === idx ? 'on' : ''}
              onClick={(e) => {
                e.preventDefault();
                setOpen(false);
                navigate(`/title/${enc(s.id)}`);
              }}
            >
              {s.poster ? <img src={s.poster} alt="" /> : <span style={{ width: 34 }} />}
              <span>
                <b style={{ display: 'block', fontSize: 14 }}>{s.title}</b>
                <span className="tiny dim">
                  {s.year ?? ''} · {s.kind === 'movie' ? t('فيلم', 'Movie') : t('مسلسل', 'Series')}
                </span>
              </span>
            </a>
          ))}
          <button onClick={submit}>
            <Icon name="search" size={16} /> {t('كل النتائج لـ', 'All results for')} “{q}”
          </button>
        </div>
      )}
    </div>
  );
}
