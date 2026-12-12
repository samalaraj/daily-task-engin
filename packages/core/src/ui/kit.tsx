import React from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, TextInputProps, TextProps, View, ViewStyle, StyleProp } from 'react-native';
import { colors, font, typeColors, statusColors } from '../theme';

export function T({ style, bold, mut, small, large, title, center, ...p }: TextProps & { bold?: boolean; mut?: boolean; small?: boolean; large?: boolean; title?: boolean; center?: boolean }) {
  return (
    <Text
      {...p}
      style={[
        s.text,
        bold && s.bold,
        mut && { color: colors.muted },
        small && { fontSize: 13, lineHeight: 18 },
        large && { fontSize: 18, lineHeight: 24 },
        title && { fontSize: 22, lineHeight: 28, fontWeight: '700' },
        center && { textAlign: 'center' },
        style,
      ]}
    />
  );
}

export function SectionTitle({ children }: { children: React.ReactNode }) {
  return <T small bold mut style={{ marginBottom: 4 }}>{children}</T>;
}

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({ label, onPress, variant = 'primary', disabled, busy, style, testID, small }: {
  label: string; onPress?: () => void; variant?: Variant; disabled?: boolean; busy?: boolean; style?: StyleProp<ViewStyle>; testID?: string; small?: boolean;
}) {
  const bg = { primary: colors.accent, secondary: colors.panel2, ghost: 'transparent', danger: 'transparent' }[variant];
  const fg = { primary: '#fff', secondary: colors.text, ghost: colors.accent, danger: colors.bad }[variant];
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        s.btn,
        { backgroundColor: pressed && variant === 'primary' ? colors.accentDark : bg, opacity: disabled ? 0.5 : 1, minHeight: small ? 34 : 46 },
        variant === 'secondary' && { borderWidth: 1, borderColor: colors.border },
        style,
      ]}
    >
      {busy ? <ActivityIndicator color={fg} /> : <T bold style={{ color: fg, fontSize: small ? 13 : 15 }}>{label}</T>}
    </Pressable>
  );
}

export function Card({ children, style, testID }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  return <View testID={testID} style={[s.card, style]}>{children}</View>;
}

export function Row({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ flexDirection: 'row', alignItems: 'center', gap: 10 }, style]}>{children}</View>;
}

export function Gap({ h = 12 }: { h?: number }) {
  return <View style={{ height: h }} />;
}

export function Chip({ label, on, onPress, testID }: { label: string; on?: boolean; onPress?: () => void; testID?: string }) {
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityState={{ selected: !!on }} onPress={onPress}
      style={[s.chip, on && { backgroundColor: colors.accent, borderColor: colors.accent }]}>
      <T small bold style={{ color: on ? '#fff' : colors.text }}>{label}</T>
    </Pressable>
  );
}

export function Chips({ children }: { children: React.ReactNode }) {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{children}</View>;
}

export function Field({ label, style, error, ...p }: TextInputProps & { label?: string; error?: string | null }) {
  return (
    <View style={{ marginBottom: 8 }}>
      {label ? <T small bold mut style={{ marginBottom: 5 }}>{label}</T> : null}
      <TextInput placeholderTextColor={colors.muted} {...p}
        style={[s.field, p.multiline && { minHeight: 72, textAlignVertical: 'top', paddingTop: 10 }, error ? { borderColor: colors.bad } : null, style]} />
      {error ? <T small bold style={{ color: colors.bad, marginTop: 4 }}>{error}</T> : null}
    </View>
  );
}

export function Screen({ children, footer }: { children: React.ReactNode; footer?: React.ReactNode }) {
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 32 }}>
        <View style={{ maxWidth: 560, width: '100%', alignSelf: 'center', padding: 16, gap: 12 }}>{children}</View>
      </ScrollView>
      {footer}
    </View>
  );
}

export function Badge({ kind }: { kind: string }) {
  const c = typeColors[kind] ?? typeColors.task;
  return (
    <View style={[s.badge, { backgroundColor: c.bg }]}>
      <T style={{ color: c.fg, fontSize: 10, fontWeight: '700', textTransform: 'uppercase' }}>{kind === 'followup' ? 'follow-up' : kind}</T>
    </View>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const c = statusColors[status] ?? statusColors.scheduled;
  return (
    <View style={[s.badge, { backgroundColor: c.bg, alignSelf: 'flex-start', marginTop: 4 }]}>
      <T style={{ color: c.fg, fontSize: 11, fontWeight: '700' }}>{c.label}</T>
    </View>
  );
}

export function Notice({ children, tone = 'info' }: { children: React.ReactNode; tone?: 'info' | 'warn' | 'ok' | 'bad' }) {
  const t = { info: [colors.accentSoft, colors.accent], warn: [colors.amberSoft, colors.amber], ok: [colors.goodSoft, colors.good], bad: [colors.badSoft, colors.bad] }[tone];
  return (
    <View style={{ backgroundColor: t[0], borderRadius: 12, padding: 12 }}>
      {typeof children === 'string' ? <T small bold style={{ color: t[1] }}>{children}</T> : children}
    </View>
  );
}

export function Divider() {
  return <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 4 }} />;
}

export const s = StyleSheet.create({
  text: { color: colors.text, fontSize: 15, lineHeight: 21, fontFamily: font.regular },
  bold: { fontWeight: '700', fontFamily: font.bold },
  btn: { borderRadius: 10, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' },
  card: { backgroundColor: colors.panel, borderColor: colors.border, borderWidth: 1, borderRadius: 16, padding: 16, gap: 8 },
  chip: { minHeight: 34, paddingHorizontal: 12, borderRadius: 17, borderWidth: 1, borderColor: colors.inputBorder, backgroundColor: colors.panel, justifyContent: 'center' },
  field: { backgroundColor: '#fff', borderColor: colors.inputBorder, borderWidth: 1.5, borderRadius: 10, minHeight: 44, paddingHorizontal: 12, fontSize: 15, color: colors.text },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 20 },
});
