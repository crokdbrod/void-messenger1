import { translate } from '../i18n';
import { mediaManager } from './mediaManager';

/**
 * Isolated Sound Effects & Custom Notification Audio Engine (React-agnostic).
 * - Synthesizes pleasant Discord-inspired harmonic defaults offline via PCM WAV buffers
 *   (zero external files, zero 404s in Tauri/WebView2/Android WebView).
 * - Stores user-uploaded custom audio files (.mp3 / .wav / .ogg, up to 3 MB) in IndexedDB.
 * - Routes playback through HTMLAudioElement + setSinkId() so sounds honor chosen speakers.
 * - Unlocks WebView2 / Android WebView autoplay policies on first user gesture.
 */

export type SoundEventId = 'ringtone' | 'ringback' | 'join' | 'leave' | 'message';

export interface CustomSoundMeta {
  eventId: SoundEventId;
  fileName: string;
  mime: string;
  size: number;
  updatedAt: number;
}

interface StoredCustomSoundRecord extends CustomSoundMeta {
  blob: Blob;
}

export interface SoundEffectsSnapshot {
  enabled: boolean;
  volume: number; // 0..1
  customSounds: Partial<Record<SoundEventId, CustomSoundMeta>>;
  previewingEvent: SoundEventId | null;
  activeLoopEvent: SoundEventId | null;
}

type SoundListener = (snapshot: SoundEffectsSnapshot) => void;

const SOUND_DB_NAME = 'void_custom_sounds_db';
const SOUND_DB_VERSION = 1;
const SOUND_STORE_NAME = 'custom_sounds';
const PREFS_STORAGE_KEY = 'void_sound_prefs_v1';
export const MAX_CUSTOM_SOUND_BYTES = 3 * 1024 * 1024; // 3 MB

const ALLOWED_EXTENSIONS = /\.(mp3|wav|ogg)$/i;
const ALLOWED_MIME_PREFIXES = [
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/ogg',
  'application/ogg',
];

export const SOUND_EVENT_CATALOG: Array<{
  id: SoundEventId;
  loopable: boolean;
}> = [
  { id: 'ringtone', loopable: true },
  { id: 'ringback', loopable: true },
  { id: 'join', loopable: false },
  { id: 'leave', loopable: false },
  { id: 'message', loopable: false },
];

// ==================== INDEXEDDB STORAGE FOR CUSTOM SOUNDS ====================

let soundDbPromise: Promise<IDBDatabase> | null = null;

function openSoundDb(): Promise<IDBDatabase> {
  if (soundDbPromise) return soundDbPromise;
  soundDbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error(translate('sound.idbUnavailable')));
      return;
    }
    const req = indexedDB.open(SOUND_DB_NAME, SOUND_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SOUND_STORE_NAME)) {
        db.createObjectStore(SOUND_STORE_NAME, { keyPath: 'eventId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error(translate('sound.idbOpenError')));
  });
  return soundDbPromise;
}

async function idbGetAllSounds(): Promise<StoredCustomSoundRecord[]> {
  const db = await openSoundDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SOUND_STORE_NAME, 'readonly');
    const req = tx.objectStore(SOUND_STORE_NAME).getAll();
    req.onsuccess = () => resolve((req.result as StoredCustomSoundRecord[]) || []);
    req.onerror = () => reject(req.error);
  });
}

async function idbPutSound(record: StoredCustomSoundRecord): Promise<void> {
  const db = await openSoundDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SOUND_STORE_NAME, 'readwrite');
    tx.objectStore(SOUND_STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDeleteSound(eventId: SoundEventId): Promise<void> {
  const db = await openSoundDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SOUND_STORE_NAME, 'readwrite');
    tx.objectStore(SOUND_STORE_NAME).delete(eventId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ==================== DISCORD-INSPIRED PCM WAV SYNTHESIZER ====================

function encodeMonoWav(samples: Float32Array, sampleRate = 44100): Blob {
  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(s * 32767), true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

interface SynthNote {
  startSec: number;
  durationSec: number;
  freq: number;
  gain: number;
  harmonic2?: number;
  harmonic3?: number;
  attackSec?: number;
  decayRate?: number;
}

function renderHarmonicNotes(notes: SynthNote[], totalDurationSec: number, sampleRate = 44100): Blob {
  const totalSamples = Math.floor(totalDurationSec * sampleRate);
  const buf = new Float32Array(totalSamples);

  for (const n of notes) {
    const startIdx = Math.max(0, Math.floor(n.startSec * sampleRate));
    const endIdx = Math.min(totalSamples, Math.floor((n.startSec + n.durationSec) * sampleRate));
    const attack = n.attackSec ?? 0.012;
    const decay = n.decayRate ?? 6.0;
    const h2 = n.harmonic2 ?? 0.22;
    const h3 = n.harmonic3 ?? 0.06;

    for (let i = startIdx; i < endIdx; i++) {
      const localT = (i - startIdx) / sampleRate;
      const tailRemaining = n.durationSec - localT;
      const envAttack = Math.min(1, localT / Math.max(0.002, attack));
      const envDecay = Math.exp(-localT * decay);
      const envRelease = tailRemaining < 0.025 ? Math.max(0, tailRemaining / 0.025) : 1;
      const env = envAttack * envDecay * envRelease;

      const phase = 2 * Math.PI * n.freq * localT;
      const wave =
        Math.sin(phase) +
        Math.sin(phase * 2) * h2 +
        Math.sin(phase * 3) * h3;

      buf[i] += wave * n.gain * env;
    }
  }

  // Soft-clip gentle limiter for warm digital saturation
  for (let i = 0; i < totalSamples; i++) {
    buf[i] = Math.tanh(buf[i] * 0.9);
  }

  return encodeMonoWav(buf, sampleRate);
}

function synthesizeDefaultWav(eventId: SoundEventId): Blob {
  switch (eventId) {
    case 'ringtone':
      // Soft Discord-style ascending marimba/synth arpeggio (2.75s loop)
      return renderHarmonicNotes(
        [
          { startSec: 0.0, durationSec: 0.42, freq: 523.25, gain: 0.32, decayRate: 5.2 }, // C5
          { startSec: 0.14, durationSec: 0.44, freq: 659.25, gain: 0.34, decayRate: 5.0 }, // E5
          { startSec: 0.28, durationSec: 0.48, freq: 783.99, gain: 0.34, decayRate: 4.8 }, // G5
          { startSec: 0.44, durationSec: 0.65, freq: 987.77, gain: 0.30, decayRate: 4.2 }, // B5
          { startSec: 0.72, durationSec: 0.42, freq: 783.99, gain: 0.26, decayRate: 5.0 }, // G5
          { startSec: 0.88, durationSec: 0.78, freq: 1046.5, gain: 0.30, decayRate: 3.8 }, // C6
          // Warm low pad bed
          { startSec: 0.0, durationSec: 1.5, freq: 261.63, gain: 0.14, harmonic2: 0.1, harmonic3: 0, attackSec: 0.06, decayRate: 2.0 },
        ],
        2.75
      );

    case 'ringback':
      // Soft ambient two-pulse outgoing waiting chime (2.9s loop)
      return renderHarmonicNotes(
        [
          { startSec: 0.04, durationSec: 0.75, freq: 440.0, gain: 0.24, harmonic2: 0.14, harmonic3: 0.02, attackSec: 0.035, decayRate: 2.6 }, // A4
          { startSec: 0.04, durationSec: 0.75, freq: 554.37, gain: 0.18, harmonic2: 0.10, harmonic3: 0.02, attackSec: 0.045, decayRate: 2.8 }, // C#5
          { startSec: 0.22, durationSec: 0.68, freq: 659.25, gain: 0.15, harmonic2: 0.08, harmonic3: 0, attackSec: 0.04, decayRate: 3.2 }, // E5
        ],
        2.9
      );

    case 'join':
      // Friendly crisp upward fifth (call accepted / joined)
      return renderHarmonicNotes(
        [
          { startSec: 0.0, durationSec: 0.22, freq: 587.33, gain: 0.34, decayRate: 8.5 }, // D5
          { startSec: 0.085, durationSec: 0.34, freq: 880.0, gain: 0.36, decayRate: 6.2 }, // A5
          { startSec: 0.085, durationSec: 0.30, freq: 1174.66, gain: 0.12, harmonic2: 0, harmonic3: 0, decayRate: 8.0 }, // D6 shimmer
        ],
        0.46
      );

    case 'leave':
      // Gentle downward drop (call ended / rejected / canceled)
      return renderHarmonicNotes(
        [
          { startSec: 0.0, durationSec: 0.22, freq: 493.88, gain: 0.30, decayRate: 8.0 }, // B4
          { startSec: 0.09, durationSec: 0.34, freq: 329.63, gain: 0.32, decayRate: 6.5 }, // E4
        ],
        0.45
      );

    case 'message':
      // Clean subtle pop chime for incoming messages
      return renderHarmonicNotes(
        [
          { startSec: 0.0, durationSec: 0.18, freq: 698.46, gain: 0.28, harmonic2: 0.16, harmonic3: 0.03, attackSec: 0.006, decayRate: 11.0 }, // F5
          { startSec: 0.055, durationSec: 0.22, freq: 1046.5, gain: 0.22, harmonic2: 0.1, harmonic3: 0, attackSec: 0.008, decayRate: 9.5 }, // C6
        ],
        0.30
      );
  }
}

// ==================== PREFERENCES PERSISTENCE ====================

interface StoredSoundPrefs {
  enabled: boolean;
  volume: number;
}

function loadSoundPrefs(): StoredSoundPrefs {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { enabled: true, volume: 0.8 };
    }
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { enabled: true, volume: 0.8 };
    const parsed = JSON.parse(raw) as Partial<StoredSoundPrefs>;
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
      volume:
        typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
          ? Math.max(0, Math.min(1, parsed.volume))
          : 0.8,
    };
  } catch {
    return { enabled: true, volume: 0.8 };
  }
}

function saveSoundPrefs(prefs: StoredSoundPrefs): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
    }
  } catch {
    // Ignore storage quota errors
  }
}

// ==================== SOUND EFFECTS ENGINE SINGLETON ====================

class SoundEffectsEngine {
  private prefs: StoredSoundPrefs = loadSoundPrefs();
  private customMeta: Partial<Record<SoundEventId, CustomSoundMeta>> = {};
  private customUrls: Partial<Record<SoundEventId, string>> = {};
  private defaultUrls: Partial<Record<SoundEventId, string>> = {};

  private loopAudio: HTMLAudioElement | null = null;
  private activeLoopEvent: SoundEventId | null = null;

  private previewAudio: HTMLAudioElement | null = null;
  private previewingEvent: SoundEventId | null = null;

  private activeOneShots: Set<HTMLAudioElement> = new Set();
  private listeners: Set<SoundListener> = new Set();

  private unlockCtx: AudioContext | null = null;
  private autoplayUnlocked = false;
  private unlockInitialized = false;
  private hydrated = false;

  constructor() {
    // Re-route active audio players automatically if user switches speakers/headphones
    mediaManager.subscribePreferences((mediaPrefs) => {
      if (this.loopAudio) {
        void mediaManager.applyAudioOutputSink(this.loopAudio, mediaPrefs.audioOutputId);
      }
      if (this.previewAudio) {
        void mediaManager.applyAudioOutputSink(this.previewAudio, mediaPrefs.audioOutputId);
      }
    });
  }

  /**
   * Loads persisted custom sounds from IndexedDB once at boot.
   */
  public async hydrate(): Promise<void> {
    if (this.hydrated) return;
    this.hydrated = true;
    try {
      const records = await idbGetAllSounds();
      for (const rec of records) {
        if (rec.blob instanceof Blob) {
          this.setCustomUrl(rec.eventId, rec.blob, {
            eventId: rec.eventId,
            fileName: rec.fileName,
            mime: rec.mime,
            size: rec.size,
            updatedAt: rec.updatedAt,
          });
        }
      }
      this.notify();
    } catch {
      // IndexedDB unavailable — built-in synthesized sounds still work
    }
  }

  /**
   * Registers one-time user-gesture listeners to unlock AudioContext and audio playback
   * on strict WebView2 / Android WebView / mobile Safari autoplay policies.
   */
  public initAutoplayUnlock(): void {
    if (this.unlockInitialized || typeof window === 'undefined') return;
    this.unlockInitialized = true;

    const unlock = () => {
      if (this.autoplayUnlocked) return;
      this.autoplayUnlocked = true;
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          if (!this.unlockCtx) {
            this.unlockCtx = new AudioCtx();
          }
          if (this.unlockCtx.state === 'suspended') {
            void this.unlockCtx.resume().catch(() => undefined);
          }
          // Play an inaudible 1-sample buffer to unlock WebView audio pipeline
          const silentBuffer = this.unlockCtx.createBuffer(1, 1, 22050);
          const src = this.unlockCtx.createBufferSource();
          src.buffer = silentBuffer;
          src.connect(this.unlockCtx.destination);
          src.start(0);
        }
      } catch {
        // Ignore AudioContext unlock error
      }
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
      window.removeEventListener('touchstart', unlock, true);
    };

    window.addEventListener('pointerdown', unlock, { capture: true, passive: true });
    window.addEventListener('keydown', unlock, { capture: true, passive: true });
    window.addEventListener('touchstart', unlock, { capture: true, passive: true });
  }

  public getSnapshot(): SoundEffectsSnapshot {
    return {
      enabled: this.prefs.enabled,
      volume: this.prefs.volume,
      customSounds: { ...this.customMeta },
      previewingEvent: this.previewingEvent,
      activeLoopEvent: this.activeLoopEvent,
    };
  }

  public subscribe(listener: SoundListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }

  public setEnabled(enabled: boolean): void {
    if (this.prefs.enabled === enabled) return;
    this.prefs = { ...this.prefs, enabled };
    saveSoundPrefs(this.prefs);
    if (!enabled) {
      this.stopLoop();
    }
    this.notify();
  }

  public setVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0.8));
    this.prefs = { ...this.prefs, volume: clamped };
    saveSoundPrefs(this.prefs);
    if (this.loopAudio) this.loopAudio.volume = clamped;
    if (this.previewAudio) this.previewAudio.volume = clamped;
    this.activeOneShots.forEach((el) => {
      el.volume = clamped;
    });
    this.notify();
  }

  private setCustomUrl(eventId: SoundEventId, blob: Blob, meta: CustomSoundMeta): void {
    const prevUrl = this.customUrls[eventId];
    if (prevUrl) {
      URL.revokeObjectURL(prevUrl);
    }
    this.customUrls[eventId] = URL.createObjectURL(blob);
    this.customMeta[eventId] = meta;
  }

  private getAudioUrl(eventId: SoundEventId): string {
    const custom = this.customUrls[eventId];
    if (custom) return custom;

    let cachedDefault = this.defaultUrls[eventId];
    if (!cachedDefault) {
      const wavBlob = synthesizeDefaultWav(eventId);
      cachedDefault = URL.createObjectURL(wavBlob);
      this.defaultUrls[eventId] = cachedDefault;
    }
    return cachedDefault;
  }

  /**
   * Validates and stores a user-uploaded custom sound file (.mp3 / .wav / .ogg, <= 3 MB) in IndexedDB.
   */
  public async uploadCustomSound(eventId: SoundEventId, file: File): Promise<CustomSoundMeta> {
    const mimeOk =
      Boolean(file.type) &&
      ALLOWED_MIME_PREFIXES.some((prefix) => file.type.toLowerCase().startsWith(prefix));
    const extOk = ALLOWED_EXTENSIONS.test(file.name);

    if (!mimeOk && !extOk) {
      throw new Error(translate('sound.invalidFormat'));
    }
    if (file.size === 0) {
      throw new Error(translate('sound.emptyAudioFile'));
    }
    if (file.size > MAX_CUSTOM_SOUND_BYTES) {
      throw new Error(translate('sound.maxSizeError'));
    }

    const record: StoredCustomSoundRecord = {
      eventId,
      fileName: file.name.slice(0, 80),
      mime: file.type || 'audio/mpeg',
      size: file.size,
      updatedAt: Date.now(),
      blob: file,
    };

    await idbPutSound(record);
    this.setCustomUrl(eventId, file, {
      eventId: record.eventId,
      fileName: record.fileName,
      mime: record.mime,
      size: record.size,
      updatedAt: record.updatedAt,
    });

    if (this.previewingEvent === eventId) {
      this.stopPreview();
    }
    this.notify();
    return this.customMeta[eventId]!;
  }

  /**
   * Removes the custom uploaded sound for an event and reverts to the built-in synth sound.
   */
  public async resetCustomSound(eventId: SoundEventId): Promise<void> {
    await idbDeleteSound(eventId);
    const prevUrl = this.customUrls[eventId];
    if (prevUrl) {
      URL.revokeObjectURL(prevUrl);
      delete this.customUrls[eventId];
    }
    delete this.customMeta[eventId];
    if (this.previewingEvent === eventId) {
      this.stopPreview();
    }
    this.notify();
  }

  /**
   * Plays a one-shot interface sound cue (e.g. 'join', 'leave', 'message')
   * routed through the user's selected audio output device.
   */
  public async play(eventId: SoundEventId, forceWhenMuted = false): Promise<void> {
    if (!forceWhenMuted && (!this.prefs.enabled || this.prefs.volume <= 0.001)) {
      return;
    }

    try {
      const url = this.getAudioUrl(eventId);
      const audio = new Audio(url);
      audio.volume = this.prefs.volume;
      this.activeOneShots.add(audio);

      const cleanup = () => {
        this.activeOneShots.delete(audio);
      };
      audio.onended = cleanup;
      audio.onerror = cleanup;

      const outputId = mediaManager.getPreferences().audioOutputId;
      await mediaManager.applyAudioOutputSink(audio, outputId);
      await audio.play();
    } catch {
      // Ignore autoplay restriction if user hasn't interacted yet
    }
  }

  /**
   * Starts a looping call alert ('ringtone' or 'ringback').
   * Automatically stops any previous loop first.
   */
  public async startLoop(eventId: 'ringtone' | 'ringback'): Promise<void> {
    if (this.activeLoopEvent === eventId && this.loopAudio && !this.loopAudio.paused) {
      return;
    }
    this.stopLoop();
    if (!this.prefs.enabled || this.prefs.volume <= 0.001) {
      return;
    }

    try {
      const url = this.getAudioUrl(eventId);
      const audio = new Audio(url);
      audio.loop = true;
      audio.volume = this.prefs.volume;
      this.loopAudio = audio;
      this.activeLoopEvent = eventId;
      this.notify();

      const outputId = mediaManager.getPreferences().audioOutputId;
      await mediaManager.applyAudioOutputSink(audio, outputId);

      // Guard in case stopLoop() was called while awaiting setSinkId()
      if (this.loopAudio !== audio) return;
      await audio.play();
    } catch {
      // If autoplay was blocked, clean up gracefully without throwing
      if (this.activeLoopEvent === eventId) {
        this.stopLoop();
      }
    }
  }

  /**
   * Immediately stops active looping ringtone / ringback.
   */
  public stopLoop(expectedEvent?: SoundEventId): void {
    if (expectedEvent && this.activeLoopEvent !== expectedEvent) return;
    if (this.loopAudio) {
      try {
        this.loopAudio.pause();
        this.loopAudio.currentTime = 0;
        this.loopAudio.src = '';
      } catch {
        // Ignore
      }
      this.loopAudio = null;
    }
    if (this.activeLoopEvent !== null) {
      this.activeLoopEvent = null;
      this.notify();
    }
  }

  /**
   * Previews any sound event in the Settings panel (toggles stop if already previewing the same event).
   */
  public async preview(eventId: SoundEventId): Promise<void> {
    if (this.previewingEvent === eventId) {
      this.stopPreview();
      return;
    }
    this.stopPreview();

    const url = this.getAudioUrl(eventId);
    const audio = new Audio(url);
    audio.volume = Math.max(0.05, this.prefs.volume);
    this.previewAudio = audio;
    this.previewingEvent = eventId;
    this.notify();

    audio.onended = () => {
      if (this.previewAudio === audio) {
        this.previewAudio = null;
        this.previewingEvent = null;
        this.notify();
      }
    };
    audio.onerror = () => {
      if (this.previewAudio === audio) {
        this.previewAudio = null;
        this.previewingEvent = null;
        this.notify();
      }
    };

    try {
      const outputId = mediaManager.getPreferences().audioOutputId;
      await mediaManager.applyAudioOutputSink(audio, outputId);
      if (this.previewAudio !== audio) return;
      await audio.play();
    } catch (err) {
      this.stopPreview();
      throw err instanceof Error
        ? err
        : new Error(translate('sound.playbackCheckFormat'));
    }
  }

  public stopPreview(): void {
    if (this.previewAudio) {
      try {
        this.previewAudio.pause();
        this.previewAudio.currentTime = 0;
        this.previewAudio.src = '';
      } catch {
        // Ignore
      }
      this.previewAudio = null;
    }
    if (this.previewingEvent !== null) {
      this.previewingEvent = null;
      this.notify();
    }
  }
}

export const soundEffects = new SoundEffectsEngine();
