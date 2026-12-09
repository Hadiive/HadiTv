import { useEffect, useState, type ReactNode } from 'react';
import type { TitleSummary } from '@nexus/shared';
import { linkProps } from '../lib/router';
import { useT } from '../lib/i18n';
import { useToasts } from '../lib/store';

const P = (d: string) => <path d={d} />;
const icons: Record<string, ReactNode> = {
  home: P('M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z'),
  film: <><rect x="3" y="4" width="18" height="16" rx="2" />{P('M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4')}</>,
  party: <>{P('M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2')}<circle cx="9" cy="7" r="4" />{P('M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75')}</>,
  ball: <><circle cx="12" cy="12" r="9" />{P('m12 7 4 3-1.5 4.5h-5L8 10zM12 7V3M16 10l4.5-1.5M14.5 14.5 17 19M9.5 14.5 7 19M8 10 3.5 8.5')}</>,
  bell: P('M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0'),
  search: <><circle cx="11" cy="11" r="7" />{P('m21 21-4.3-4.3')}</>,
  user: <><circle cx="12" cy="8" r="4" />{P('M4 21a8 8 0 0 1 16 0')}</>,
  settings: <><circle cx="12" cy="12" r="3" />{P('M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z')}</>,
  shield: P('M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'),
  play: <path d="M7 4.5v15l13-7.5z" fill="currentColor" stroke="none" />,
  pause: <><rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" /><rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" /></>,
  plus: P('M12 5v14M5 12h14'),
  check: P('M20 6 9 17l-5-5'),
  x: P('M18 6 6 18M6 6l12 12'),
  heart: P('M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z'),
  back: P('M19 12H5M12 19l-7-7 7-7'),
  fwd10: <>{P('M12 5V2l4 4-4 4V7a6 6 0 1 0 6 6')}<text x="9" y="16" fontSize="7" fill="currentColor" stroke="none">10</text></>,
  back10: <>{P('M12 5V2L8 6l4 4V7a6 6 0 1 1-6 6')}<text x="9" y="16" fontSize="7" fill="currentColor" stroke="none">10</text></>,
  volume: <>{P('M11 5 6 9H2v6h4l5 4zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14')}</>,
  mute: <>{P('M11 5 6 9H2v6h4l5 4zM23 9l-6 6M17 9l6 6')}</>,
  full: P('M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3'),
  cc: <><rect x="2" y="5" width="20" height="14" rx="2" />{P('M10 10.5a2 2 0 1 0 0 3M17 10.5a2 2 0 1 0 0 3')}</>,
  next: <>{P('M5 4l10 8-10 8z')}{P('M19 5v14')}</>,
  pip: <><rect x="2" y="4" width="20" height="16" rx="2" /><rect x="12" y="12" width="8" height="6" rx="1" fill="currentColor" /></>,
  chat: P('M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'),
  share: <>{P('M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8M16 6l-4-4-4 4M12 2v13')}</>,
  star: P('m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z'),
  external: P('M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3'),
  trash: P('M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6'),
  moon: P('M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z'),
  clock: <><circle cx="12" cy="12" r="9" />{P('M12 7v5l3 3')}</>,
  dice: <><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="8" cy="8" r="1.3" fill="currentColor" /><circle cx="16" cy="16" r="1.3" fill="currentColor" /><circle cx="12" cy="12" r="1.3" fill="currentColor" /></>,
  grid: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
  up: P('m18 15-6-6-6 6'),
  down: P('m6 9 6 6 6-6'),
  eye: <>{P('M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z')}<circle cx="12" cy="12" r="3" /></>,
  eyeoff: P('M17.9 17.9A10 10 0 0 1 12 20c-7 0-11-8-11-8a18 18 0 0 1 5.1-5.9M9.9 4.2A9 9 0 0 1 12 4c7 0 11 8 11 8a18 18 0 0 1-2.2 3.2M1 1l22 22'),
  logout: P('M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9'),
  sliders: P('M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6'),
};

export function Icon({ name, size }: { name: keyof typeof icons | string; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={size ? { width: size, height: size } : undefined}>
      {icons[name] ?? null}
    </svg>
  );
}

export function Link({ to, className, children, ...rest }: { to: string; className?: string; children: ReactNode; title?: string; 'aria-label'?: string }) {
  return (
    <a {...linkProps(to)} className={className} {...rest}>
      {children}
    </a>
  );
}

export function Avatar({ name, url, size }: { name: string; url?: string | null; size?: 'sm' | 'lg' }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className={`avatar ${size ?? ''}`} aria-hidden="true">
      {url && !broken ? <img src={url} alt="" loading="lazy" onError={() => setBroken(true)} /> : (name || '?').trim().charAt(0).toUpperCase()}
    </span>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="switch">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-label={label} />
      <span />
    </label>
  );
}

export function Setting({ title, desc, children }: { title: string; desc?: string; children: ReactNode }) {
  return (
    <div className="setting">
      <div className="txt">
        <b>{title}</b>
        {desc && <small>{desc}</small>}
      </div>
      {children}
    </div>
  );
}

export function Modal({ title, onClose, children, actions }: { title: string; onClose: () => void; children: ReactNode; actions?: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
        {actions && <div className="modal-actions">{actions}</div>}
      </div>
    </div>
  );
}

export function Toasts() {
  const list = useToasts();
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

export function DemoTag() {
  const t = useT();
  return <span className="demo-tag" title={t('محتوى تجريبي مرخّص مجانًا وليس محتوى حقيقيًا من مزوّد', 'Free-licensed demo content, not from a real provider')}>{t('تجريبي', 'DEMO')}</span>;
}

type Summary = TitleSummary & { availability?: string };

export function availabilityLabel(a: string | undefined, t: ReturnType<typeof useT>) {
  switch (a) {
    case 'playable':
      return t('متاح للتشغيل', 'Playable');
    case 'external':
      return t('متاح على منصة رسمية', 'On an official platform');
    case 'coming_soon':
      return t('قريبًا', 'Coming soon');
    case 'unavailable':
      return t('غير متاح حاليًا', 'Not available');
    default:
      return '';
  }
}

export function Poster({ item, progress }: { item: Summary; progress?: number }) {
  const t = useT();
  const [broken, setBroken] = useState(false);
  return (
    <Link to={`/title/${encodeURIComponent(item.id)}`} className="poster" aria-label={item.title}>
      <div className="poster-img">
        {item.images.poster && !broken ? <img src={item.images.poster} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} /> : <div style={{ display: 'grid', placeItems: 'center', height: '100%', padding: 10, textAlign: 'center', fontWeight: 700 }}>{item.title}</div>}
      </div>
      {item.availability && <span className={`avail ${item.availability}`} title={availabilityLabel(item.availability, t)} />}
      {item.demo && (
        <div className="badges">
          <DemoTag />
        </div>
      )}
      {progress != null && progress > 0 && (
        <div className="progress-bar" style={{ marginTop: 6 }}>
          <i style={{ width: `${Math.min(100, progress * 100)}%` }} />
        </div>
      )}
      <div className="poster-title">{item.title}</div>
      <div className="poster-meta">
        {item.year && <span>{item.year}</span>}
        {item.rating ? <span>★ {item.rating.toFixed(1)}</span> : null}
        <span>{item.kind === 'movie' ? t('فيلم', 'Movie') : item.kind === 'anime' ? t('أنمي', 'Anime') : t('مسلسل', 'Series')}</span>
      </div>
    </Link>
  );
}

export function Rail({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="section">
      <div className="section-head">
        <h2>{title}</h2>
        <span className="spacer" />
        {action}
      </div>
      {children}
    </section>
  );
}

export function SkeletonRail() {
  return (
    <div className="rail">
      {Array.from({ length: 8 }, (_, i) => (
        <div key={i}>
          <div className="skeleton" style={{ aspectRatio: '2/3' }} />
          <div className="skeleton" style={{ height: 12, marginTop: 8, width: '70%' }} />
        </div>
      ))}
    </div>
  );
}

export function ErrorBox({ error, retry }: { error: Error; retry?: () => void }) {
  const t = useT();
  return (
    <div className="notice err">
      <span>⚠️</span>
      <div style={{ flex: 1 }}>
        {(error as { status?: number }).status === 0 ? t('تعذّر الاتصال بالخادم.', 'Could not reach the server.') : error.message}
      </div>
      {retry && (
        <button className="btn sm" onClick={retry}>
          {t('إعادة المحاولة', 'Retry')}
        </button>
      )}
    </div>
  );
}
