/**
 * Persistent per-peer local audio preferences store (React-agnostic).
 * Keyed by peerId (fingerprint / pubkey):
 * - volume: 0..200 (default 100; 101..200 applies safe GainNode boost)
 * - muted: boolean (local mute only; never affects other participants)
 */

export interface PeerAudioPref {
  volume: number; // 0..200 (%)
  muted: boolean;
}

export const DEFAULT_PEER_AUDIO_PREF: PeerAudioPref = {
  volume: 100,
  muted: false,
};

export const PEER_AUDIO_MIN_VOLUME = 0;
export const PEER_AUDIO_MAX_VOLUME = 200;

const STORAGE_KEY = 'void_peer_audio_prefs_v1';

type PeerAudioPrefsListener = (map: Record<string, PeerAudioPref>) => void;

export function clampPeerVolume(volume: number): number {
  if (!Number.isFinite(volume)) return DEFAULT_PEER_AUDIO_PREF.volume;
  return Math.max(PEER_AUDIO_MIN_VOLUME, Math.min(PEER_AUDIO_MAX_VOLUME, Math.round(volume)));
}

function normalizePref(raw: unknown): PeerAudioPref | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<PeerAudioPref>;
  const volume =
    typeof obj.volume === 'number' ? clampPeerVolume(obj.volume) : DEFAULT_PEER_AUDIO_PREF.volume;
  const muted = typeof obj.muted === 'boolean' ? obj.muted : false;
  if (volume === DEFAULT_PEER_AUDIO_PREF.volume && !muted) {
    return null;
  }
  return { volume, muted };
}

function safeReadPrefsMap(): Record<string, PeerAudioPref> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return {};
    }
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};

    const clean: Record<string, PeerAudioPref> = {};
    for (const [peerId, val] of Object.entries(parsed)) {
      if (!peerId) continue;
      const norm = normalizePref(val);
      if (norm) {
        clean[peerId] = norm;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function safeWritePrefsMap(map: Record<string, PeerAudioPref>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or private mode restrictions
  }
}

class PeerAudioPrefsStore {
  private prefsMap: Record<string, PeerAudioPref> = safeReadPrefsMap();
  private listeners = new Set<PeerAudioPrefsListener>();

  public getAll(): Record<string, PeerAudioPref> {
    return { ...this.prefsMap };
  }

  public getPeerPref(peerId: string | null | undefined): PeerAudioPref {
    if (!peerId) return { ...DEFAULT_PEER_AUDIO_PREF };
    const found = this.prefsMap[peerId];
    return found ? { ...found } : { ...DEFAULT_PEER_AUDIO_PREF };
  }

  public subscribe(listener: PeerAudioPrefsListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const snap = this.getAll();
    this.listeners.forEach((fn) => fn(snap));
  }

  private commit(peerId: string, nextPref: PeerAudioPref): void {
    if (!peerId) return;
    const clamped: PeerAudioPref = {
      volume: clampPeerVolume(nextPref.volume),
      muted: Boolean(nextPref.muted),
    };

    const nextMap = { ...this.prefsMap };
    if (clamped.volume === DEFAULT_PEER_AUDIO_PREF.volume && !clamped.muted) {
      delete nextMap[peerId];
    } else {
      nextMap[peerId] = clamped;
    }

    this.prefsMap = nextMap;
    safeWritePrefsMap(nextMap);
    this.notify();
  }

  public setPeerVolume(peerId: string, volume: number): void {
    if (!peerId) return;
    const prev = this.getPeerPref(peerId);
    const clamped = clampPeerVolume(volume);
    this.commit(peerId, {
      volume: clamped,
      // Auto-unmute if user drags slider above 0 while muted
      muted: clamped > 0 && prev.muted ? false : prev.muted,
    });
  }

  public togglePeerMute(peerId: string): void {
    if (!peerId) return;
    const prev = this.getPeerPref(peerId);
    this.commit(peerId, {
      ...prev,
      muted: !prev.muted,
    });
  }

  public resetPeerAudio(peerId: string): void {
    if (!peerId) return;
    this.commit(peerId, { ...DEFAULT_PEER_AUDIO_PREF });
  }

  public clearAll(): void {
    this.prefsMap = {};
    safeWritePrefsMap({});
    this.notify();
  }
}

export const peerAudioPrefs = new PeerAudioPrefsStore();
