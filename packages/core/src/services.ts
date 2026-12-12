import type { AbstractPowerSyncDatabase } from '@powersync/common';

/**
 * The few things that differ between the phone app and the browser app.
 * Each app provides these; every screen and rule is shared (packages/core).
 */
export interface SpeechHandlers {
  onPartial?: (text: string) => void;
  onFinal: (text: string) => void;
  onError?: (message: string) => void;
  onEnd?: () => void;
}

export interface PlatformServices {
  platform: 'android' | 'ios' | 'web';
  /** Default server address. The browser app uses its own address. */
  defaultServerUrl: string;
  /** Whether people may change the server address (phone apps only). */
  canChangeServer: boolean;
  /** Shown in Settings, e.g. "0.2.0 (Android, build 14)". */
  version: string;

  storage: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    remove(key: string): Promise<void>;
  };

  /**
   * Opens (or reopens) this person's own copy of their data on the device, so PlanAhead works with
   * no internet (PowerSync: op-sqlite on phones, wa-sqlite in the browser). Without it, the app only
   * uses the server.
   */
  openDatabase?(userId: string): Promise<AbstractPowerSyncDatabase>;

  /** Speech to text and text to speech. The Voice AI work builds on this. */
  speech?: {
    available(): Promise<boolean>;
    start(handlers: SpeechHandlers): Promise<() => void>;
    say(text: string): void;
    stopSaying(): void;
  };

  phone: {
    call(number: string): void;
    openUrl(url: string): void;
  };

  /** Reminders: asks permission and returns a token the server can send to, or null. */
  notifications?: {
    register(vapidPublicKey: string | null): Promise<{ kind: 'expo' | 'webpush'; token: string; keys?: { p256dh: string; auth: string } } | null>;
  };

  /** "Are you sure?" before deleting. Without it, the app goes ahead. */
  confirm?(message: string): Promise<boolean>;

  /** Saves a file the person can open: a contact card (.vcf) opens the phone's own Add Contact screen. */
  saveFile?(filename: string, content: string, mimeType: string): Promise<void>;

  /** Takes a photo of a business card (or picks one). Returns a small JPEG data URL to keep, and a larger one to read text from. */
  pickCardPhoto?(): Promise<{ keep: string; read: string } | null>;

  /** Reads the text on a photo (business cards). Best effort; may need internet the first time. */
  readText?(imageDataUrl: string): Promise<string>;

  /** Installing the browser app on the home screen (browser only). */
  install?: {
    state(): 'installed' | 'available' | 'ios' | 'manual';
    prompt(): Promise<void>;
    onChange(handler: () => void): () => void;
  };

  /** The Light AI on this device (Gemma 3 1B), for Talk. Absent where it can't run. */
  ai?: OnDeviceAi;

  /** Fires when the app comes back to the front, so screens can refresh. Returns an unsubscribe function. */
  onForeground?(handler: () => void): () => void;
}

/** Same shape as SamalaCare's: the phone app runs the model with LiteRT-LM, the browser with MediaPipe (WebGPU). */
export interface OnDeviceAi {
  /** Whether this device is strong enough to run the model. */
  supported(): Promise<{ ok: boolean; reason?: string; ramGb?: number }>;
  status(): Promise<'missing' | 'downloading' | 'ready'>;
  /** Downloads the model once from the PlanAhead server. Progress 0..1. */
  download(serverUrl: string, onProgress: (p: number) => void): Promise<void>;
  remove(): Promise<void>;
  /** Runs one prompt and returns the model's text. */
  generate(prompt: string): Promise<string>;
  /** Start loading the model early (when Talk opens), so the first answer is quicker. */
  warmUp?(): void;
  /** How big the download is, for the Settings card. */
  downloadLabel: string;
}
