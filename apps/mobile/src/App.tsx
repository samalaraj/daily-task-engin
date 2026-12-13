import React, { useMemo } from 'react';
import { Alert, AppState, Linking, Platform } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as SecureStore from 'expo-secure-store';
import * as Notifications from 'expo-notifications';
import { PowerSyncDatabase } from '@powersync/react-native';
import { AppSchema, colors, PlanAheadApp, type PlatformServices } from '@planahead/core';
import { makePhoneAi, phoneSpeech } from './phoneVoice';

// Phone versions of the few platform pieces. Every screen is shared with the browser app.

const SERVER_URL: string =
  process.env.EXPO_PUBLIC_SERVER_URL || (Constants.expoConfig?.extra?.serverUrl as string) || 'https://planahead.example.in';

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

// SecureStore keys may only hold letters, digits, ".", "-" and "_".
const key = (k: string) => k.replace(/[^a-zA-Z0-9._-]/g, '_');

/**
 * The offline copy on the phone is encrypted (SQLCipher). Its key is made on first use and kept in the
 * phone's secure storage (Keychain on iPhone, Keystore on Android), one per signed-in person.
 */
async function databaseKey(userId: string) {
  const name = `planahead_dbkey_${userId.replace(/[^a-zA-Z0-9]/g, '')}`;
  let k = await SecureStore.getItemAsync(name);
  if (!k) {
    const bytes = new Uint8Array(32);
    const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
    if (c?.getRandomValues) c.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    k = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    await SecureStore.setItemAsync(name, k);
  }
  return k;
}

const dbs = new Map<string, PowerSyncDatabase>();

function makeServices(): PlatformServices {
  const build = process.env.EXPO_PUBLIC_BUILD_NUMBER;
  return {
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
    defaultServerUrl: SERVER_URL,
    canChangeServer: true,
    version: `${Constants.expoConfig?.version ?? 'dev'} (${Platform.OS === 'ios' ? 'iPhone' : 'Android'}${build ? `, build ${build}` : ''})`,
    storage: {
      get: (k) => SecureStore.getItemAsync(key(k)),
      set: (k, v) => SecureStore.setItemAsync(key(k), v),
      remove: (k) => SecureStore.deleteItemAsync(key(k)),
    },
    async openDatabase(userId) {
      const existing = dbs.get(userId);
      if (existing && !existing.closed) return existing;
      const db = new PowerSyncDatabase({
        schema: AppSchema,
        database: { dbFilename: `planahead-${userId}.db`, sqliteOptions: { encryptionKey: await databaseKey(userId) } },
      });
      await db.init();
      dbs.set(userId, db);
      return db;
    },
    speech: phoneSpeech,
    ai: makePhoneAi(),
    phone: {
      call(n) { Linking.openURL(`tel:${n}`); },
      openUrl(u) { Linking.openURL(u); },
    },
    notifications: {
      async register() {
        if (!Device.isDevice) return null;
        if (Platform.OS === 'android') {
          await Notifications.setNotificationChannelAsync('reminders', { name: 'Reminders', importance: Notifications.AndroidImportance.HIGH });
        }
        const { status } = await Notifications.requestPermissionsAsync();
        if (status !== 'granted') return null;
        const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
        const { data } = await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
        return { kind: 'expo', token: data };
      },
    },
    confirm(message) {
      return new Promise((resolve) => Alert.alert('PlanAhead', message, [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Yes', style: 'destructive', onPress: () => resolve(true) },
      ], { cancelable: true, onDismiss: () => resolve(false) }));
    },
    onForeground(handler) {
      const sub = AppState.addEventListener('change', (s) => { if (s === 'active') handler(); });
      return () => sub.remove();
    },
  };
}

export default function App() {
  const services = useMemo(makeServices, []);
  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
        <StatusBar style="dark" />
        <PlanAheadApp services={services} />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
