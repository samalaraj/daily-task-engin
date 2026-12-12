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

// ---------- Extras brought back from the original web app ----------

/** Shrinks a photo to fit in maxDim pixels and returns it as a JPEG data URL. */
async function shrink(file: File, maxDim: number, quality: number) {
  const bitmap = await createImageBitmap(file);
  let { width, height } = bitmap;
  if (width > height && width > maxDim) { height = Math.round((height * maxDim) / width); width = maxDim; }
  else if (height > maxDim) { width = Math.round((width * maxDim) / height); height = maxDim; }
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', quality);
}

/** Opens the camera (on phones) or a file picker, for a business card photo. */
function pickCardPhoto(): Promise<{ keep: string; read: string } | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.setAttribute('capture', 'environment');
    input.style.display = 'none';
    input.onchange = async () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) return resolve(null);
      try {
        // A small copy is kept with the contact; a larger one is used only to read the text.
        resolve({ keep: await shrink(file, 480, 0.6), read: await shrink(file, 1400, 0.85) });
      } catch { resolve(null); }
    };
    document.body.appendChild(input);
    input.click();
  });
}

let tesseract: Promise<any> | null = null;
/** Reads the text on a photo with Tesseract.js, loaded only when first needed. */
async function readText(image: string): Promise<string> {
  tesseract ??= new Promise((resolve, reject) => {
    if ((window as any).Tesseract) return resolve((window as any).Tesseract);
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
    s.onload = () => resolve((window as any).Tesseract);
    s.onerror = () => { tesseract = null; reject(new Error('Could not load the card reader. Check the internet.')); };
    document.head.appendChild(s);
  });
  const T = await tesseract;
  const { data } = await T.recognize(image, 'eng');
  return data.text ?? '';
}

/** Speech to text with the browser's own recognition (Chrome, Edge, Safari). */
function browserSpeech(): PlatformServices['speech'] {
  const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  return {
    async available() { return !!SR; },
    async start(h) {
      const r = new SR();
      r.continuous = false;
      r.interimResults = true;
      r.lang = navigator.language || 'en-IN';
      r.onresult = (e: any) => {
        let text = '';
        let final = false;
        for (let i = 0; i < e.results.length; i++) { text += e.results[i][0].transcript; final = e.results[i].isFinal; }
        if (final) h.onFinal(text); else h.onPartial?.(text);
      };
      r.onerror = (e: any) => h.onError?.(String(e.error ?? 'error'));
      r.onend = () => h.onEnd?.();
      r.start();
      return () => { try { r.stop(); } catch { /* already stopped */ } };
    },
    say(text) { window.speechSynthesis?.speak(new SpeechSynthesisUtterance(text)); },
    stopSaying() { window.speechSynthesis?.cancel(); },
  };
}

/** "Install app": Android/desktop Chrome give a real prompt; iPhone needs Share → Add to Home Screen. */
function installer(): NonNullable<PlatformServices['install']> {
  let deferred: any = null;
  const listeners = new Set<() => void>();
  const fire = () => listeners.forEach((f) => f());
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; fire(); });
  window.addEventListener('appinstalled', () => { deferred = null; fire(); });
  return {
    state() {
      if (window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true) return 'installed';
      if (deferred) return 'available';
      return /iphone|ipad|ipod/i.test(navigator.userAgent) ? 'ios' : 'manual';
    },
    async prompt() {
      if (!deferred) return;
      deferred.prompt();
      await deferred.userChoice;
      deferred = null;
      fire();
    },
    onChange(f) { listeners.add(f); return () => { listeners.delete(f); }; },
  };
}

function saveFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return Promise.resolve();
}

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
    confirm: async (message) => window.confirm(message),
    saveFile,
    pickCardPhoto,
    readText,
    speech: browserSpeech(),
    install: installer(),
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
