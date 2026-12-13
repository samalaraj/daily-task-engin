import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { Api, Me } from '../data/api';
import { OfflineApi } from '../data/offline';
import { LocalData } from '../data/local';
import { PlanAheadConnector } from '../data/connector';
import { SYNCED_TABLES } from '../data/schema';
import type { PlatformServices } from '../services';

const TOKEN_KEY = 'planahead.session';
const SERVER_KEY = 'planahead.server';
// The signed-in person, kept so the app opens with no internet.
const ME_KEY = 'planahead.me';

/** Where this device's copy of the data stands. */
export interface SyncState {
  /** This device keeps a copy (PowerSync). False until it is open, or where unsupported. */
  available: boolean;
  /** Connected to the sync service right now. */
  connected: boolean;
  /** Sending or receiving changes right now. */
  busy: boolean;
  /** Has a full copy at least once, so it can work offline. */
  hasSynced: boolean;
  lastSyncedAt: Date | null;
  /** Changes made on this device not yet saved on the server. */
  pending: number;
}
const NO_SYNC: SyncState = { available: false, connected: false, busy: false, hasSynced: false, lastSyncedAt: null, pending: 0 };

export type Tab = 'create' | 'plan' | 'today' | 'contacts' | 'settings' | 'talk';

const SETTINGS_KEY = 'planahead.voice';
/** Choices kept on this device only. */
export interface DeviceSettings { readAloud: boolean; aiEnabled: boolean }
const DEFAULT_SETTINGS: DeviceSettings = { readAloud: true, aiEnabled: true };
export interface ToastAction { label: string; onPress(): void }
export interface Toast { text: string; action?: ToastAction }

interface AppState {
  services: PlatformServices;
  api: OfflineApi;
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
  toast: Toast | null;
  /** A short message at the bottom. With an action, it shows a button (e.g. "View in Plan") and stays longer. */
  showToast(text: string, action?: ToastAction): void;
  /** Which day the Plan tab shows. Other screens can jump there ("View in Plan"). */
  planDate: string | null;
  openPlan(date: string): void;
  sync: SyncState;
  /** Try to reach the sync service again now. */
  syncNow(): void;
  /** Opens Talk; closeTalk goes back to the tab you were on. */
  openTalk(): void;
  closeTalk(): void;
  settings: DeviceSettings;
  /**
   * The form on screen that the 🎙️ button fills (a new contact, a meeting…). When there is one, the
   * button listens to one sentence and fills every box of that form; otherwise it opens Talk.
   */
  voiceTarget: VoiceTarget | null;
  setVoiceTarget: React.Dispatch<React.SetStateAction<VoiceTarget | null>>;
  setSetting<K extends keyof DeviceSettings>(k: K, v: DeviceSettings[K]): void;
}

export interface VoiceTarget {
  /** What it makes, for the listening banner: "a new contact", "a meeting". */
  label: string;
  /** An example to say, shown while listening. */
  example: string;
  fill(text: string): void;
}

const Ctx = createContext<AppState | null>(null);

export function useApp() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useApp outside AppProvider');
  return c;
}

/**
 * Loads data with the API and reloads it whenever something changes anywhere in the app,
 * including changes that arrive from the person's other devices.
 */
/**
 * Makes this screen's form the one the 🎙️ button fills, while the screen is showing.
 * `fill` may change on every render; the latest one is used.
 */
export function useVoiceTarget(label: string, example: string, fill: (text: string) => void, active = true) {
  const { setVoiceTarget } = useApp();
  const latest = useRef(fill);
  latest.current = fill;
  useEffect(() => {
    if (!active) return;
    const t: VoiceTarget = { label, example, fill: (x) => latest.current(x) };
    setVoiceTarget(t);
    return () => setVoiceTarget((cur) => (cur === t ? null : cur));
  }, [label, example, active, setVoiceTarget]);
}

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
  const [me, setMeState] = useState<Me | null>(null);
  const meRef = useRef<Me | null>(null);
  meRef.current = me;
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<Tab>('today');
  const [version, setVersion] = useState(0);
  const [toast, setToast] = useState<Toast | null>(null);
  const [planDate, setPlanDate] = useState<string | null>(null);
  const [settings, setSettings] = useState<DeviceSettings>(DEFAULT_SETTINGS);
  const lastTab = useRef<Tab>('today');
  const [voiceTarget, setVoiceTarget] = useState<VoiceTarget | null>(null);
  const [sync, setSync] = useState<SyncState>(NO_SYNC);
  const dbRef = useRef<AbstractPowerSyncDatabase | null>(null);
  const connectRef = useRef<() => void>(() => undefined);

  const api = useMemo(() => new OfflineApi(serverUrl, () => tokenRef.current), [serverUrl]);

  const setMe = useCallback((m: Me) => {
    setMeState(m);
    services.storage.set(ME_KEY, JSON.stringify(m)).catch(() => undefined);
  }, [services]);

  /** Forget the person on this device: session, cached profile and the offline copy. */
  const forget = useCallback(async () => {
    tokenRef.current = null;
    api.detach();
    const db = dbRef.current;
    dbRef.current = null;
    setSync(NO_SYNC);
    try { await db?.disconnectAndClear(); } catch { /* already closed */ }
    await services.storage.remove(TOKEN_KEY);
    await services.storage.remove(ME_KEY);
    setMeState(null);
  }, [api, services]);

  useEffect(() => {
    (async () => {
      const saved = services.canChangeServer ? await services.storage.get(SERVER_KEY) : null;
      const url = saved || services.defaultServerUrl;
      if (saved) setServer(saved);
      tokenRef.current = await services.storage.get(TOKEN_KEY);
      try { const s = await services.storage.get(SETTINGS_KEY); if (s) setSettings({ ...DEFAULT_SETTINGS, ...JSON.parse(s) }); } catch { /* keep defaults */ }
      if (tokenRef.current) {
        try {
          const m = await new Api(url, () => tokenRef.current).me();
          setMeState(m);
          await services.storage.set(ME_KEY, JSON.stringify(m));
        } catch (e) {
          const status = (e as { status?: number }).status;
          if (status === 401) { tokenRef.current = null; await services.storage.remove(TOKEN_KEY); await services.storage.remove(ME_KEY); }
          else {
            // No internet (or the server is down): open with what this device already has.
            const cached = await services.storage.get(ME_KEY);
            if (cached) { try { setMeState(JSON.parse(cached) as Me); } catch { /* unreadable: sign in again */ } }
          }
        }
      }
      setReady(true);
    })();
  }, [services]);

  // The device's own copy (PowerSync): open it for the signed-in person, keep it in step with the
  // server whenever there's a connection, and answer the screens from it once it has synced once.
  const userId = me?.id;
  useEffect(() => {
    if (!userId || !services.openDatabase) return;
    let stopped = false;
    const cleanups: Array<() => void> = [];
    (async () => {
      let db: AbstractPowerSyncDatabase;
      try { db = await services.openDatabase!(userId); }
      catch (e) { console.warn('PlanAhead: could not open the offline copy; using the server only', e); return; }
      if (stopped) return;
      dbRef.current = db;
      const local = new LocalData(db, () => meRef.current!);

      // Counted per action the person took (adding a task writes several rows in one go).
      const refreshPending = async () => {
        let n: number;
        try { n = (await db.getOptional<{ n: number }>('SELECT count(DISTINCT tx_id) AS n FROM ps_crud'))?.n ?? 0; }
        catch { try { n = (await db.getUploadQueueStats()).count; } catch { return; /* closed */ } }
        if (!stopped) setSync((x) => (x.pending === n ? x : { ...x, pending: n }));
      };
      const refreshStatus = () => {
        const s = db.currentStatus;
        if (s.hasSynced && !api.isLocal) { api.attach(local); setVersion((v) => v + 1); }
        setSync((x) => ({
          ...x, available: true, connected: s.connected, hasSynced: !!s.hasSynced, lastSyncedAt: s.lastSyncedAt ?? null,
          busy: !!(s.dataFlowStatus?.uploading || s.dataFlowStatus?.downloading),
        }));
      };
      const refreshMe = async () => {
        // Settings changed on another device arrive through the copy too.
        const fresh = await local.meFromDevice().catch(() => null);
        const cur = meRef.current;
        if (!fresh || !cur || stopped) return;
        const merged = { ...cur, ...fresh } as Me;
        if (JSON.stringify(merged) !== JSON.stringify(cur)) setMe(merged);
      };

      cleanups.push(db.registerListener({ statusChanged: () => { refreshStatus(); refreshPending(); } }));
      cleanups.push(db.onChange(
        { onChange: () => { setVersion((v) => v + 1); refreshPending(); if (api.isLocal) refreshMe(); } },
        { tables: SYNCED_TABLES, throttleMs: 200 },
      ));
      refreshStatus();
      refreshPending();

      const connector = new PlanAheadConnector(api, () => { forget(); });
      connectRef.current = () => { db.connect(connector).catch((e) => console.warn('PlanAhead: sync is not reachable', e)); };
      connectRef.current();
    })();
    return () => {
      stopped = true;
      cleanups.forEach((f) => f());
      connectRef.current = () => undefined;
    };
  }, [userId, services, api, forget, setMe]);

  useEffect(() => services.onForeground?.(() => setVersion((v) => v + 1)), [services]);

  const value: AppState = {
    services, api, me, setMe, ready, serverUrl, tab, setTab, version, toast, sync,
    async setServerUrl(url) { await services.storage.set(SERVER_KEY, url); setServer(url); },
    async signedIn(token, m) { tokenRef.current = token; await services.storage.set(TOKEN_KEY, token); setMe(m); setTab('today'); },
    async signOut() {
      try { await api.signOut(); } catch { /* offline: forget locally anyway */ }
      await forget();
    },
    changed() { setVersion((v) => v + 1); },
    showToast(text, action) {
      const t: Toast = { text, action };
      setToast(t);
      setTimeout(() => setToast((cur) => (cur === t ? null : cur)), action ? 6000 : 3000);
    },
    planDate,
    openPlan(date) { setPlanDate(date); setTab('plan'); setToast(null); },
    syncNow() { connectRef.current(); },
    settings, voiceTarget, setVoiceTarget,
    openTalk() { if (tab !== 'talk') lastTab.current = tab; services.speech?.stopSaying(); setTab('talk'); },
    closeTalk() { services.speech?.stopSaying(); setTab(lastTab.current); },
    setSetting(k, v) {
      setSettings((s) => { const n = { ...s, [k]: v }; services.storage.set(SETTINGS_KEY, JSON.stringify(n)).catch(() => undefined); return n; });
    },
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
