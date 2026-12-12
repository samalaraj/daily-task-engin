'use client';

import React, { useMemo } from 'react';
import { View } from 'react-native';
import { PowerSyncDatabase } from '@powersync/web';
import { AppSchema, PlanAheadApp, type PlatformServices } from '@planahead/core';

// Browser versions of the few platform pieces. Everything else is shared with the phone app.

function b64ToBytes(b64url: string) {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

const dbs = new Map<string, PowerSyncDatabase>();

function makeServices(): PlatformServices {
  // The browser app is served by the same server as the API (Caddy passes /api on),
  // so it talks to its own address unless NEXT_PUBLIC_SERVER_URL says otherwise (local development).
  const server = process.env.NEXT_PUBLIC_SERVER_URL || window.location.origin;
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    // Keep the files this first visit loaded, so the app also opens with no internet next time
    // (the service worker only sees requests from the second visit on). Same cache as public/sw.js.
    navigator.serviceWorker.ready.then(async () => {
      const own = performance.getEntriesByType('resource').map((e) => e.name)
        .filter((u) => u.startsWith(window.location.origin) && !/\/(api|sync)\//.test(u));
      const cache = await caches.open('planahead-app-v1');
      await Promise.all(['/', ...own].map((u) => cache.match(u).then((hit) => (hit ? undefined : cache.add(u))).catch(() => undefined)));
    }).catch(() => undefined);
  }
  return {
    platform: 'web',
    defaultServerUrl: server,
    canChangeServer: false,
    version: process.env.NEXT_PUBLIC_APP_VERSION ?? 'dev',
    storage: {
      async get(k) { return window.localStorage.getItem(k); },
      async set(k, v) { window.localStorage.setItem(k, v); },
      async remove(k) { window.localStorage.removeItem(k); },
    },
    // The offline copy lives in the browser's own storage (wa-sqlite on OPFS or IndexedDB).
    // The worker files are copied to /@powersync by scripts/assets.mjs.
    async openDatabase(userId) {
      const existing = dbs.get(userId);
      if (existing && !existing.closed) return existing;
      const db = new PowerSyncDatabase({
        schema: AppSchema,
        database: { dbFilename: `planahead-${userId}.db`, worker: '/@powersync/worker.js' },
        sync: { worker: '/@powersync/worker.js' },
      });
      await db.init();
      dbs.set(userId, db);
      return db;
    },
    phone: {
      call(n) { window.location.href = `tel:${n}`; },
      openUrl(u) { window.open(u, '_blank', 'noopener'); },
    },
    notifications: {
      async register() {
        if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
        if ((await Notification.requestPermission()) !== 'granted') return null;
        const res = await fetch(`${server.replace(/\/+$/, '')}/api/push/vapid-public-key`);
        const { key } = await res.json();
        if (!key) return null;
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
        const j = sub.toJSON();
        return { kind: 'webpush', token: j.endpoint!, keys: { p256dh: j.keys!.p256dh, auth: j.keys!.auth } };
      },
    },
    onForeground(handler) {
      const f = () => { if (document.visibilityState === 'visible') handler(); };
      document.addEventListener('visibilitychange', f);
      return () => document.removeEventListener('visibilitychange', f);
    },
  };
}

export default function WebApp() {
  const services = useMemo(makeServices, []);
  return (
    <View style={{ flex: 1, minHeight: '100%' as unknown as number }}>
      <PlanAheadApp services={services} />
    </View>
  );
}
