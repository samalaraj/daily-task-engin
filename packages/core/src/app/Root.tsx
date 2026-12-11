import React from 'react';
import { Pressable, View } from 'react-native';
import { AppProvider, Tab, useApp } from './AppContext';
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
        <View pointerEvents="none" style={{ position: 'absolute', bottom: 86, left: 16, right: 16, alignItems: 'center' }}>
          <View style={{ backgroundColor: colors.text, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 16 }}>
            <T small bold style={{ color: '#fff' }} testID="toast">{toast}</T>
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
