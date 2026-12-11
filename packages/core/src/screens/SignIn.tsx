import React, { useState } from 'react';
import { useApp } from '../app/AppContext';
import { Button, Card, Chip, Chips, Field, Gap, Notice, Screen, T } from '../ui/kit';

export function SignIn() {
  const { api, services, signedIn, serverUrl, setServerUrl } = useApp();
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState(serverUrl);

  async function submit() {
    setMsg(null);
    if (!email.trim() || !password) return setMsg({ text: 'Enter your email and password.', bad: true });
    setBusy(true);
    try {
      if (mode === 'signup') {
        const r = await api.signUp(email.trim(), password);
        setMsg({ text: r.message });
        setMode('login');
      } else {
        const r = await api.logIn(email.trim(), password, services.platform);
        await signedIn(r.session_token, r.me);
      }
    } catch (e) {
      setMsg({ text: (e as Error).message, bad: true });
    } finally { setBusy(false); }
  }

  async function resend() {
    if (!email.trim()) return setMsg({ text: 'Enter your email first.', bad: true });
    try { setMsg({ text: (await api.resendVerification(email.trim())).message }); } catch (e) { setMsg({ text: (e as Error).message, bad: true }); }
  }

  return (
    <Screen>
      <Gap h={40} />
      <T title center>PlanAhead</T>
      <T center mut>Your day, planned the evening before.</T>
      <Card>
        <Chips>
          <Chip testID="mode-login" label="Log in" on={mode === 'login'} onPress={() => setMode('login')} />
          <Chip testID="mode-signup" label="Sign up" on={mode === 'signup'} onPress={() => setMode('signup')} />
        </Chips>
        <Gap h={4} />
        <Field testID="email" label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" autoComplete="email" />
        <Field testID="password" label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} onSubmitEditing={submit} />
        {msg ? <Notice tone={msg.bad ? 'bad' : 'ok'}>{msg.text}</Notice> : null}
        <Button testID="submit" label={mode === 'login' ? 'Log in' : 'Create account'} onPress={submit} busy={busy} />
        {mode === 'login' ? <Button variant="ghost" small label="Resend verification email" onPress={resend} /> : null}
      </Card>
      {services.canChangeServer ? (
        <Card>
          <Field label="Server address" value={server} onChangeText={setServer} autoCapitalize="none" keyboardType="url" />
          <Button variant="secondary" small label="Use this server" onPress={() => setServerUrl(server.trim())} />
        </Card>
      ) : null}
    </Screen>
  );
}
