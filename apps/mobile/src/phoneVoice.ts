// Talk on the phone: speech to text (expo-speech-recognition), reading aloud (expo-speech), and
// The Light AI (Gemma 3 1B via the planahead-ai module). The same as SamalaCare's phone app.
import { Platform } from 'react-native';
import * as Speech from 'expo-speech';
import * as Network from 'expo-network';
import * as FileSystem from 'expo-file-system/legacy';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import type { OnDeviceAi, PlatformServices, SpeechHandlers } from '@planahead/core';
import PlanAheadAi from 'planahead-ai';

export const phoneSpeech: NonNullable<PlatformServices['speech']> = {
  async available() {
    try { return ExpoSpeechRecognitionModule.isRecognitionAvailable(); } catch { return false; }
  },
  async start(h: SpeechHandlers) {
    const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!perm.granted) throw new Error('Please allow the microphone for PlanAhead in your phone Settings, or type instead.');
    // Keeps listening until you tap stop. Phones end a listening session after a pause,
    // so a new one is started quietly and everything heard so far is kept.
    let committed = ''; // text from finished sessions
    let segment = ''; // final text from the current session
    let interim = '';
    let stopped = false;
    let finished = false;
    let lang = 'en-IN';
    let fatal: string | null = null;
    const startedAt = Date.now();
    const join = (...parts: string[]) => parts.map((x) => x.trim()).filter(Boolean).join(' ');
    const finish = () => {
      if (finished) return;
      finished = true;
      subs.forEach((x) => x.remove());
      const text = join(committed, segment, interim);
      if (text) h.onFinal(text);
      else if (fatal) h.onError?.(fatal);
      h.onEnd?.();
    };
    const begin = () => {
      segment = ''; interim = '';
      ExpoSpeechRecognitionModule.start({
        lang,
        interimResults: true,
        continuous: true,
        addsPunctuation: true,
        // The phone's normal speech service; it works offline when the phone has the language downloaded.
        requiresOnDeviceRecognition: false,
        // Wait through pauses instead of stopping after a second or two of silence (Android).
        androidIntentOptions: {
          EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS: 8000,
          EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS: 6000,
          EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS: 15000,
        },
        // Tell iPhone this is dictation, which keeps listening through pauses.
        iosTaskHint: 'dictation',
      });
    };
    const subs = [
      ExpoSpeechRecognitionModule.addListener('result', (e) => {
        const t = e.results[0]?.transcript ?? '';
        if (e.isFinal) {
          // Android sends each finished phrase on its own; iPhone sends the whole session so far.
          // Some phones repeat the whole session so far: then replace rather than add.
          const repeats = segment && t.toLowerCase().startsWith(segment.toLowerCase());
          segment = Platform.OS === 'ios' || repeats ? t : join(segment, t);
          interim = '';
        } else {
          interim = t;
        }
        h.onPartial?.(Platform.OS === 'ios' ? join(committed, interim || segment) : join(committed, segment, interim));
      }),
      ExpoSpeechRecognitionModule.addListener('error', (e) => {
        if (e.error === 'no-speech' || e.error === 'speech-timeout' || e.error === 'aborted') return; // just a pause
        if (e.error === 'language-not-supported' && lang !== 'en-US') { lang = 'en-US'; return; }
        if (e.error === 'not-allowed') fatal = 'Please allow the microphone for PlanAhead in your phone Settings, or type instead.';
        else if (e.error === 'busy') return;
        else fatal = `Voice stopped (${e.error}). You can type instead.`;
      }),
      ExpoSpeechRecognitionModule.addListener('end', () => {
        if (Platform.OS === 'ios') committed = join(committed, segment || interim);
        else committed = join(committed, segment, interim);
        segment = ''; interim = '';
        // Start again after a pause, unless you tapped stop (or 10 minutes passed).
        if (!stopped && !fatal && Date.now() - startedAt < 10 * 60_000) {
          setTimeout(() => { if (!stopped) { try { begin(); } catch { finish(); } } else finish(); }, 50);
        } else {
          finish();
        }
      }),
    ];
    begin();
    return () => {
      stopped = true;
      try { ExpoSpeechRecognitionModule.stop(); } catch { finish(); }
      // If the phone doesn't send "end" (for example between sessions), finish anyway.
      setTimeout(finish, 1500);
    };
  },
  say(text) { Speech.stop(); Speech.speak(text, { language: 'en-IN', rate: 0.95 }); },
  stopSaying() { Speech.stop(); },
};

const MODEL_FILE = `${FileSystem.documentDirectory ?? ''}planahead-model.litertlm`;

export function makePhoneAi(): OnDeviceAi {
  const ai = PlanAheadAi;
  if (!ai) {
    // Show the card anyway, so a missing AI part is visible rather than silently hidden.
    const missing = async () => { throw new Error('The Light AI is not available in this version of the app.'); };
    return {
      downloadLabel: 'about 550 MB',
      async supported() { return { ok: false, ramGb: 0, reason: 'The Light AI part did not load in this version of the app (code: no-module). Talk still works with the built-in reader.' }; },
      async status() { return 'missing'; },
      download: missing, remove: missing, generate: missing,
    };
  }
  let downloading = false;
  return {
    downloadLabel: 'about 550 MB',
    async supported() {
      let info: ReturnType<typeof ai.deviceInfo>;
      try { info = ai.deviceInfo(); } catch (e) {
        return { ok: false, ramGb: 0, reason: `The Light AI could not start on this phone (${e instanceof Error ? e.message : 'unknown'}).` };
      }
      return info.supported
        ? { ok: true, ramGb: info.ramGb }
        : { ok: false, ramGb: info.ramGb, reason: `This phone has about ${Math.round(info.ramGb)} GB of memory. The Light AI needs about 6 GB. Talk still works: it is understood by the built-in reader.` };
    },
    async status() {
      if (downloading) return 'downloading';
      const f = await FileSystem.getInfoAsync(MODEL_FILE);
      return f.exists && (f.size ?? 0) > 100_000_000 ? 'ready' : 'missing';
    },
    async download(serverUrl, onProgress) {
      const net = await Network.getNetworkStateAsync();
      if (net.type !== Network.NetworkStateType.WIFI) throw new Error('Please connect to Wi-Fi first. The download is about 550 MB.');
      downloading = true;
      try {
        const tmp = `${MODEL_FILE}.part`;
        const url = `${serverUrl.replace(/\/+$/, '')}/models/planahead-model.litertlm`;
        const dl = FileSystem.createDownloadResumable(url, tmp, {}, (p) => {
          if (p.totalBytesExpectedToWrite > 0) onProgress(p.totalBytesWritten / p.totalBytesExpectedToWrite);
        });
        const res = await dl.downloadAsync();
        if (!res || res.status !== 200) {
          await FileSystem.deleteAsync(tmp, { idempotent: true });
          throw new Error('The AI file is not on the server yet. See "The Light AI model for Talk" in the deployment guide.');
        }
        await FileSystem.moveAsync({ from: tmp, to: MODEL_FILE });
      } finally {
        downloading = false;
      }
    },
    async remove() {
      await ai.unload();
      await FileSystem.deleteAsync(MODEL_FILE, { idempotent: true });
    },
    async generate(prompt) {
      return ai.generate(MODEL_FILE.replace('file://', ''), prompt);
    },
  };
}
