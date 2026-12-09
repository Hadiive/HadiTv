import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Me, Preferences } from '@nexus/shared';
import { get, patch } from './api';

export interface AppConfig {
  name: string;
  mode: string;
  discordClientId: string | null;
  activityUrlMappings: Array<{ prefix: string; target: string }>;
  vapidPublicKey: string | null;
  attributions: string[];
  demoContent: boolean;
  devLogin: boolean;
}

interface Session {
  config: AppConfig;
  me: Me | null;
  prefs: Preferences | null;
  refresh: () => Promise<void>;
  savePrefs: (p: Partial<Preferences> | Record<string, unknown>) => Promise<void>;
}

const Ctx = createContext<Session | null>(null);

export function SessionProvider({ config, children }: { config: AppConfig; children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    const r = await get<{ user: Me | null; preferences?: Preferences }>('/api/me');
    setMe(r.user);
    setPrefs(r.preferences ?? null);
    setLoaded(true);
  }, []);

  const savePrefs = useCallback(async (p: Partial<Preferences> | Record<string, unknown>) => {
    const next = await patch<Preferences>('/api/me/preferences', p);
    setPrefs(next);
  }, []);

  useEffect(() => {
    refresh().catch(() => setLoaded(true));
  }, [refresh]);

  const value = useMemo(() => ({ config, me, prefs, refresh, savePrefs }), [config, me, prefs, refresh, savePrefs]);
  if (!loaded) return <div className="boot"><div className="boot-logo">NEXUS<span>+</span></div></div>;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  const s = useContext(Ctx);
  if (!s) throw new Error('SessionProvider missing');
  return s;
}

/** Small data hook with abort + refresh; keeps previous data while reloading. */
export function useData<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(!!path);
  const [tick, setTick] = useState(0);
  const ctl = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!path) return;
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setLoading(true);
    get<T>(path, c.signal)
      .then((d) => {
        if (!c.signal.aborted) {
          setData(d);
          setError(null);
        }
      })
      .catch((e: Error) => {
        if (e.name !== 'AbortError' && !c.signal.aborted) setError(e);
      })
      .finally(() => !c.signal.aborted && setLoading(false));
    return () => c.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, tick, ...deps]);
  const reload = useCallback(() => setTick((x) => x + 1), []);
  return { data, error, loading, reload, setData };
}

// ---------- toasts ----------
type Toast = { id: number; text: string; kind: 'info' | 'error' | 'ok' };
const toastListeners = new Set<(t: Toast[]) => void>();
let toasts: Toast[] = [];
let toastId = 0;
export function toast(text: string, kind: Toast['kind'] = 'info') {
  const t = { id: ++toastId, text, kind };
  toasts = [...toasts.slice(-3), t];
  toastListeners.forEach((l) => l(toasts));
  setTimeout(() => {
    toasts = toasts.filter((x) => x.id !== t.id);
    toastListeners.forEach((l) => l(toasts));
  }, 4200);
}
export function useToasts() {
  const [list, setList] = useState<Toast[]>(toasts);
  useEffect(() => {
    toastListeners.add(setList);
    return () => void toastListeners.delete(setList);
  }, []);
  return list;
}
