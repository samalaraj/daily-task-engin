import React, { useEffect, useState } from 'react';
import { Platform, View } from 'react-native';
import { useApp } from '../app/AppContext';
import { Api, ApiError, LoginKind, Me } from '../data/api';
import { colors } from '../theme';
import { Button, Card, Field, Gap, Notice, Screen, T } from '../ui/kit';

// Log in with a mobile number, like SamalaCare.
//   First time, or forgot PIN: number → 6-digit code → make a PIN.
//   Every time after:          number → PIN.
// There is no SMS yet, so the server sends the code back and it is shown on screen.
// Email can be added later as another way in: the API already takes kind 'mobile' | 'email'.

type Step = 'number' | 'pin' | 'code' | 'setPin' | 'server';

/** The last number used to log in on this device, so it is filled in next time. */
const LAST_LOGIN_KEY = 'planahead.lastLogin';

interface Pending { token: string; me: Me }

const digits = (t: string) => t.replace(/\D/g, '').slice(0, 6);
const big = { fontSize: 28, letterSpacing: 10, textAlign: 'center' as const };

export function SignIn() {
  const { api, services, signedIn, serverUrl, setServerUrl } = useApp();
  const kind: LoginKind = 'mobile';
  const [step, setStep] = useState<Step>('number');
  const [value, setValue] = useState('');
  const [isNew, setIsNew] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [shownCode, setShownCode] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [resetPin, setResetPin] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [server, setServer] = useState(serverUrl);

  useEffect(() => {
    services.storage.get(LAST_LOGIN_KEY).then((v) => { if (v) setValue(v); }).catch(() => undefined);
  }, [services]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Something went wrong. Please try again.'); } finally { setBusy(false); }
  };

  const go = (s: Step) => { setError(null); setStep(s); };

  const getCode = async () => {
    const r = await api.requestCode(kind, value);
    setSentTo(r.sent_to); setShownCode(r.code); setCode(''); go('code');
  };

  // Number typed: PIN if this account has one, otherwise a code (which also makes a new account).
  const next = () => run(async () => {
    const r = await api.lookup(kind, value);
    setIsNew(!r.exists); setResetPin(false);
    if (r.exists && r.has_pin) { setPin(''); go('pin'); return; }
    await getCode();
  });

  const finish = async (p: Pending) => {
    await services.storage.set(LAST_LOGIN_KEY, value.trim());
    await signedIn(p.token, p.me);
  };

  const verify = () => run(async () => {
    const r = await api.verifyCode(kind, value, code, services.platform, isNew ? name.trim() : undefined);
    const p = { token: r.session_token, me: r.me };
    if (!r.has_pin || resetPin) { setPending(p); setPin(''); setPin2(''); go('setPin'); return; }
    await finish(p);
  });

  const pinLogIn = () => run(async () => {
    const r = await api.pinLogIn(kind, value, pin, services.platform);
    await finish({ token: r.session_token, me: r.me });
  });

  const savePin = () => run(async () => {
    if (!pending) return;
    if (pin !== pin2) { setPin(''); setPin2(''); throw new ApiError("The two PINs don't match. Please type them again.", 400); }
    await new Api(api.baseUrl, () => pending.token).setPin(pin);
    await finish(pending);
  });

  return (
    <Screen>
      <Gap h={32} />
      <T title center>PlanAhead</T>
      <T center mut>Your day, planned the evening before.</T>

      {step === 'number' && (
        <Card>
          <T large bold>Log in or sign up</T>
          <T mut>Type your mobile number. New here? The same button makes your account.</T>
          <Field testID="mobile" label="Mobile number" value={value} onChangeText={setValue} keyboardType="phone-pad"
            autoComplete="tel" textContentType="telephoneNumber" placeholder="98765 43210" onSubmitEditing={next} />
          {error ? <Notice tone="bad">{error}</Notice> : null}
          <Button testID="continue" label="Continue" busy={busy} disabled={!value.trim()} onPress={next} />
        </Card>
      )}

      {step === 'pin' && (
        <Card>
          <T large bold>Enter your PIN</T>
          <T mut>For {value.trim()}</T>
          <Field testID="pin" label="PIN" value={pin} onChangeText={(t) => setPin(digits(t))} keyboardType="number-pad" secureTextEntry
            maxLength={6} style={big} onSubmitEditing={pinLogIn} autoFocus />
          {error ? <Notice tone="bad">{error}</Notice> : null}
          <Button testID="pin-login" label="Log in" busy={busy} disabled={pin.length < 4} onPress={pinLogIn} />
          <Button variant="ghost" small label="Forgot your PIN? Get a code instead" onPress={() => run(async () => { setResetPin(true); await getCode(); })} />
          <Button variant="ghost" small label="Use a different number" onPress={() => go('number')} />
        </Card>
      )}

      {step === 'code' && (
        <Card>
          <T large bold>{isNew ? 'Make your account' : 'Enter your code'}</T>
          {shownCode ? (
            <View testID="shown-code" style={{ backgroundColor: colors.accentSoft, borderRadius: 12, padding: 14, alignItems: 'center', gap: 4 }}>
              <T small bold style={{ color: colors.accent }}>Your code for {sentTo}</T>
              <T style={{ fontSize: 32, lineHeight: 40, letterSpacing: 8, fontWeight: '700', color: colors.accent }}>{shownCode}</T>
              <T small mut center>Type it below. It works for 10 minutes.</T>
            </View>
          ) : <T mut>Sent to {sentTo}</T>}
          {isNew ? <Field testID="name" label="Your name" value={name} onChangeText={setName} autoComplete="name" /> : null}
          <Field testID="code" label="6-digit code" value={code} onChangeText={(t) => setCode(digits(t))} keyboardType="number-pad"
            autoComplete={Platform.OS === 'android' ? 'sms-otp' : 'one-time-code'} textContentType="oneTimeCode" maxLength={6}
            style={big} onSubmitEditing={verify} />
          {error ? <Notice tone="bad">{error}</Notice> : null}
          <Button testID="verify" label="Continue" busy={busy} disabled={code.length !== 6 || (isNew && !name.trim())} onPress={verify} />
          <Button variant="ghost" small label="Get a new code" onPress={() => run(getCode)} />
          <Button variant="ghost" small label="Back" onPress={() => go('number')} />
        </Card>
      )}

      {step === 'setPin' && (
        <Card>
          <T large bold>{resetPin ? 'Make a new PIN' : 'Make your PIN'}</T>
          <T mut>Choose 4 to 6 numbers. Next time, on any phone or computer, just type your mobile number and this PIN.</T>
          <Field testID="new-pin" label="New PIN" value={pin} onChangeText={(t) => setPin(digits(t))} keyboardType="number-pad" secureTextEntry maxLength={6} style={big} />
          <Field testID="new-pin-2" label="Type it again" value={pin2} onChangeText={(t) => setPin2(digits(t))} keyboardType="number-pad" secureTextEntry maxLength={6} style={big} onSubmitEditing={savePin} />
          {error ? <Notice tone="bad">{error}</Notice> : null}
          <Button testID="save-pin" label="Save PIN" busy={busy} disabled={pin.length < 4 || pin2.length < 4} onPress={savePin} />
          <Button testID="skip-pin" variant="ghost" small label="Not now" onPress={() => pending && run(() => finish(pending))} />
        </Card>
      )}

      {step === 'server' && (
        <Card>
          <Field label="Server address" value={server} onChangeText={setServer} autoCapitalize="none" keyboardType="url" />
          <Button variant="secondary" small label="Use this server" onPress={() => run(async () => { await setServerUrl(server.trim()); go('number'); })} />
          <Button variant="ghost" small label="Back" onPress={() => go('number')} />
        </Card>
      )}

      {services.canChangeServer && step === 'number' ? (
        <Button variant="ghost" small label={`Server: ${serverUrl.replace(/^https?:\/\//, '')} · Change`} onPress={() => go('server')} />
      ) : null}
      <Gap h={16} />
      <T testID="app-version" small mut center>PlanAhead · version {services.version}</T>
    </Screen>
  );
}
