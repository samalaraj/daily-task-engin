import React, { useMemo } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as SecureStore from 'expo-secure-store';
import * as Notifications from 'expo-notifications';
import { colors, PlanAheadApp, type PlatformServices } from '@planahead/core';
import { makePhoneAi, phoneSpeech } from './phoneVoice';

// Phone versions of the few platform pieces. Every screen is shared with the browser app.

const SERVER_URL: string =
  process.env.EXPO_PUBLIC_SERVER_URL || (Constants.expoConfig?.extra?.serverUrl as string) || 'https://planahead.example.in';

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

// SecureStore keys may only hold letters, digits, ".", "-" and "_".
const key = (k: string) => k.replace(/[^a-zA-Z0-9._-]/g, '_');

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
