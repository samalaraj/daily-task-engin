// Speech in the browser (Web Speech API), the same way as SamalaCare's browser app.
import type { PlatformServices, SpeechHandlers } from '@planahead/core';

type SR = {
  lang: string; interimResults: boolean; continuous: boolean; maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void; abort(): void;
};

function speechRecognition(): (new () => SR) | null {
  const w = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const isMobile = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const lang = () => navigator.language || 'en-IN';

export const webSpeech: NonNullable<PlatformServices['speech']> = {
  async available() { return speechRecognition() !== null; },
  async start(h: SpeechHandlers) {
    const Rec = speechRecognition();
    if (!Rec) throw new Error("Voice isn't available in this browser. Type instead, or use your keyboard's 🎤.");
    // Keeps listening until you tap stop. Browsers end a session after a pause, so a new one is
    // started quietly and everything heard so far is kept.
    let committed = '';
    let sessionFinal = '';
    let interim = '';
    let stopped = false;
    let finished = false;
    let fatal: string | null = null;
    let current: SR | null = null;
    const startedAt = Date.now();
    const join = (...parts: string[]) => parts.map((x) => x.trim()).filter(Boolean).join(' ');
    const finish = () => {
      if (finished) return;
      finished = true;
      const text = join(committed, sessionFinal, interim);
      if (text) h.onFinal(text);
      else if (fatal) h.onError?.(fatal);
      h.onEnd?.();
    };
    const begin = () => {
      sessionFinal = ''; interim = '';
      const r = new Rec();
      r.lang = lang();
      r.interimResults = true;
      // Phone browsers repeat words in continuous mode, so there it restarts after each phrase instead.
      r.continuous = !isMobile();
      r.maxAlternatives = 1;
      r.onresult = (e) => {
        let fin = '';
        let mid = '';
        for (let i = 0; i < e.results.length; i++) {
          const res = e.results[i];
          if (res.isFinal) fin += ' ' + res[0].transcript; else mid += ' ' + res[0].transcript;
        }
        sessionFinal = fin; interim = mid;
        h.onPartial?.(join(committed, sessionFinal, interim));
      };
      r.onerror = (e) => {
        if (e.error === 'no-speech' || e.error === 'aborted') return; // just a pause
        fatal = e.error === 'not-allowed' || e.error === 'service-not-allowed'
          ? 'Please allow the microphone for PlanAhead (the icon in the address bar), or type instead.'
          : e.error === 'network' ? 'Voice needs the internet in this browser. You can type instead.'
          : `Voice stopped (${e.error}). You can type instead.`;
      };
      r.onend = () => {
        committed = join(committed, sessionFinal, interim);
        sessionFinal = ''; interim = '';
        if (!stopped && !fatal && Date.now() - startedAt < 10 * 60_000) {
          try { begin(); } catch { finish(); }
        } else finish();
      };
      current = r;
      r.start();
    };
    begin();
    return () => {
      stopped = true;
      try { current?.stop(); } catch { finish(); }
      setTimeout(finish, 1500);
    };
  },
  say(text) {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang();
    u.rate = 1;
    window.speechSynthesis.speak(u);
  },
  stopSaying() { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); },
};
