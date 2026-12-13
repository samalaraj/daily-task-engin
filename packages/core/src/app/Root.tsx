import React from 'react';
import { Pressable, View } from 'react-native';
import { AppProvider, Tab, useApp, type SyncState } from './AppContext';
import type { PlatformServices } from '../services';
import { colors } from '../theme';
import { Gap, Screen, T } from '../ui/kit';
import { SignIn } from '../screens/SignIn';
import { Create } from '../screens/Create';
import { PlanScreen } from '../screens/Plan';
import { Today } from '../screens/Today';
import { Contacts } from '../screens/Contacts';
import { Settings } from '../screens/Settings';
import { Talk } from '../screens/Talk';

const TABS: Array<[Tab, string, string]> = [
  ['create', '＋', 'Create'], ['plan', '▦', 'Plan'], ['today', '✓', 'Today'], ['contacts', '☺', 'Contacts'], ['settings', '⚙', 'Settings'],
];

/** One line under the name: whether changes are saved on the server yet, or waiting for internet. */
export function syncLabel(s: SyncState): { text: string; tone: 'ok' | 'busy' | 'offline' } | null {
  if (!s.available) return null;
  const waiting = s.pending === 1 ? '1 change waiting to sync' : `${s.pending} changes waiting to sync`;
  if (!s.connected) {
    if (!s.hasSynced) return { text: 'Offline · connect once to keep a copy on this device', tone: 'offline' };
    return { text: s.pending ? `Offline · ${waiting}` : 'Offline · working from this device', tone: 'offline' };
  }
  if (s.busy || s.pending) return { text: s.pending ? `Syncing · ${waiting}` : 'Syncing…', tone: 'busy' };
  return { text: 'Synced', tone: 'ok' };
}

function SyncLine() {
  const { sync, syncNow } = useApp();
  const l = syncLabel(sync);
  if (!l) return null;
  const color = l.tone === 'ok' ? colors.good : l.tone === 'busy' ? colors.accent : colors.amber;
  return (
    <Pressable onPress={syncNow} accessibilityRole="button" accessibilityLabel={`${l.text}. Tap to sync now.`} testID="sync-status">
      <T small bold style={{ color }}>{l.tone === 'offline' ? '○ ' : '● '}{l.text}</T>
    </Pressable>
  );
}

function Shell() {
  const { ready, me, tab, setTab, toast, openTalk } = useApp();
  if (!ready) return <Screen><Gap h={80} /><T center mut>Getting things ready…</T></Screen>;
  if (!me) return <SignIn />;
  const body = { create: <Create />, plan: <PlanScreen />, today: <Today />, contacts: <Contacts />, settings: <Settings />, talk: <Talk /> }[tab];
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={{ paddingHorizontal: 18, paddingVertical: 10, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.bg }}>
        <T bold large>PlanAhead</T>
        <T small mut>{me.name}</T>
        <SyncLine />
      </View>
      <Screen>{body}</Screen>
      {tab !== 'talk' ? (
        <Pressable testID="talk-fab" accessibilityRole="button" accessibilityLabel="Talk to PlanAhead" onPress={openTalk}
          style={{ position: 'absolute', right: 16, bottom: 84, width: 60, height: 60, borderRadius: 30, backgroundColor: colors.accent,
            alignItems: 'center', justifyContent: 'center', shadowColor: colors.accent, shadowOpacity: 0.35, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 6 }}>
          <T style={{ fontSize: 26, lineHeight: 32, color: '#fff' }}>🎙️</T>
        </Pressable>
      ) : null}
      {toast ? (
        <View pointerEvents="box-none" style={{ position: 'absolute', bottom: 86, left: 16, right: 16, alignItems: 'center' }}>
          <View style={{ backgroundColor: colors.text, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 14, maxWidth: 528 }}>
            <T small bold style={{ color: '#fff', flexShrink: 1 }} testID="toast">{toast.text}</T>
            {toast.action ? (
              <Pressable onPress={toast.action.onPress} accessibilityRole="button" testID="toast-action">
                <T small bold style={{ color: '#9DB0FF' }}>{toast.action.label}</T>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', borderTopWidth: 1, borderColor: colors.border, backgroundColor: colors.panel, paddingBottom: 6 }}>
        {TABS.map(([key, icon, label]) => (
          <Pressable key={key} testID={`tab-${key}`} accessibilityRole="tab" accessibilityState={{ selected: tab === key }}
            onPress={() => setTab(key)} style={{ flex: 1, alignItems: 'center', paddingVertical: 8 }}>
            <T style={{ fontSize: 20, color: tab === key ? colors.accent : colors.muted }}>{icon}</T>
            <T small bold style={{ color: tab === key ? colors.accent : colors.muted }}>{label}</T>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** The whole PlanAhead app. The phone app and the browser app each render this with their own services. */
export function PlanAheadApp({ services }: { services: PlatformServices }) {
  return <AppProvider services={services}><Shell /></AppProvider>;
}
