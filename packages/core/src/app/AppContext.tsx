import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Api, Me } from '../data/api';
import type { PlatformServices } from '../services';

const TOKEN_KEY = 'planahead.session';
const SERVER_KEY = 'planahead.server';

export type Tab = 'create' | 'plan' | 'today' | 'contacts' | 'settings' | 'talk';

const SETTINGS_KEY = 'planahead.voice';
/** Choices kept on this device only. */
export interface DeviceSettings { readAloud: boolean; aiEnabled: boolean }
const DEFAULT_SETTINGS: DeviceSettings = { readAloud: true, aiEnabled: true };

interface AppState {
  services: PlatformServices;
  api: Api;
  me: Me | null;
  setMe(me: Me): void;
  ready: boolean;
  serverUrl: string;
  setServerUrl(url: string): Promise<void>;
  signedIn(token: string, me: Me): Promise<void>;
  signOut(): Promise<void>;
  tab: Tab;
  setTab(t: Tab): void;
  /** Bumped after any change, so every screen reloads its data. */
  version: number;
  changed(): void;
  toast: string | null;
  showToast(text: string): void;
  /** Opens Talk; closeTalk goes back to the tab you were on. */
  openTalk(): void;
  closeTalk(): void;
  settings: DeviceSettings;
  setSetting<K extends keyof DeviceSettings>(k: K, v: DeviceSettings[K]): void;
}

const Ctx = createContext<AppState | null>(null);

export function useApp() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useApp outside AppProvider');
  return c;
}

/** Loads data with the API and reloads it whenever something changes anywhere in the app. */
export function useLoad<T>(load: (api: Api) => Promise<T>, deps: unknown[] = []) {
  const { api, version } = useApp();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    setLoading(true);
    try { setData(await load(api)); setError(null); } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
  }, [api, ...deps]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { reload(); }, [reload, version]);
  return { data, error, loading, reload };
}

export function AppProvider({ services, children }: { services: PlatformServices; children: React.ReactNode }) {
  const tokenRef = useRef<string | null>(null);
  const [serverUrl, setServer] = useState(services.defaultServerUrl);
  const [me, setMe] = useState<Me | null>(null);
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<Tab>('today');
  const [version, setVersion] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [settings, setSettings] = useState<DeviceSettings>(DEFAULT_SETTINGS);
  const lastTab = useRef<Tab>('today');

  const api = useMemo(() => new Api(serverUrl, () => tokenRef.current), [serverUrl]);

  useEffect(() => {
    (async () => {
      const saved = services.canChangeServer ? await services.storage.get(SERVER_KEY) : null;
      const url = saved || services.defaultServerUrl;
      if (saved) setServer(saved);
      tokenRef.current = await services.storage.get(TOKEN_KEY);
      try { const s = await services.storage.get(SETTINGS_KEY); if (s) setSettings({ ...DEFAULT_SETTINGS, ...JSON.parse(s) }); } catch { /* keep defaults */ }
      if (tokenRef.current) {
        try { setMe(await new Api(url, () => tokenRef.current).me()); }
        catch (e) { if ((e as { status?: number }).status === 401) { tokenRef.current = null; await services.storage.remove(TOKEN_KEY); } }
      }
      setReady(true);
    })();
  }, [services]);

  useEffect(() => services.onForeground?.(() => setVersion((v) => v + 1)), [services]);

  const value: AppState = {
    services, api, me, setMe, ready, serverUrl, tab, setTab, version, toast, settings,
    openTalk() { if (tab !== 'talk') lastTab.current = tab; services.speech?.stopSaying(); setTab('talk'); },
    closeTalk() { services.speech?.stopSaying(); setTab(lastTab.current); },
    setSetting(k, v) {
      setSettings((s) => { const n = { ...s, [k]: v }; services.storage.set(SETTINGS_KEY, JSON.stringify(n)).catch(() => undefined); return n; });
    },
    async setServerUrl(url) { await services.storage.set(SERVER_KEY, url); setServer(url); },
    async signedIn(token, m) { tokenRef.current = token; await services.storage.set(TOKEN_KEY, token); setMe(m); setTab('today'); },
    async signOut() {
      try { await api.signOut(); } catch { /* offline: forget locally anyway */ }
      tokenRef.current = null; await services.storage.remove(TOKEN_KEY); setMe(null);
    },
    changed() { setVersion((v) => v + 1); },
    showToast(text) { setToast(text); setTimeout(() => setToast((t) => (t === text ? null : t)), 2600); },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
