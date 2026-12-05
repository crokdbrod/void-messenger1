import { translate } from '../i18n';
import type { LocalIdentity, PeerContact, UserProfile } from '../types/messenger';

export type { UserProfile };

export const PROFILE_NICKNAME_MAX = 32;
export const PROFILE_USERNAME_MIN = 3;
export const PROFILE_USERNAME_MAX = 24;
export const PROFILE_BIO_MAX = 190;
export const AVATAR_TARGET_SIZE = 160;
/** Strict payload cap (<= 38 KB total Data URL string) to protect localStorage & WebRTC SCTP */
export const AVATAR_MAX_DATA_URL_BYTES = 38 * 1024;
const AVATAR_HARD_INCOMING_CAP = 64 * 1024;

export const USERNAME_REGEX = /^[a-z0-9_.]{3,24}$/;

export function normalizeUsernameInput(raw: string): string {
  return raw
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_.]/g, '')
    .slice(0, PROFILE_USERNAME_MAX);
}

export function sanitizeStoredUsername(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = normalizeUsernameInput(raw);
  return USERNAME_REGEX.test(cleaned) ? cleaned : undefined;
}

export function isValidUsername(raw: string): boolean {
  const cleaned = raw.trim().replace(/^@+/, '').toLowerCase();
  return USERNAME_REGEX.test(cleaned);
}

const OWN_PROFILE_STORAGE_KEY = 'void_user_profile_v1';
const PEER_PROFILES_STORAGE_KEY = 'void_peer_profiles_v1';

export interface ProfileStoreSnapshot {
  ownProfile: UserProfile | null;
  peerProfiles: Record<string, UserProfile>;
}

type ProfileListener = (snapshot: ProfileStoreSnapshot) => void;

function safeReadJson<T>(key: string): T | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function safeWriteJson(key: string, value: unknown): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function safeRemoveKey(key: string): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage access restriction
  }
}

export function sanitizeAvatarDataUrl(
  value: unknown,
  maxBytes = AVATAR_HARD_INCOMING_CAP
): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // Allow strictly safe raster data URLs (no SVG/HTML/script vectors)
  if (
    !trimmed.startsWith('data:image/webp;base64,') &&
    !trimmed.startsWith('data:image/jpeg;base64,') &&
    !trimmed.startsWith('data:image/png;base64,')
  ) {
    return null;
  }
  if (trimmed.length > maxBytes) {
    return null;
  }
  return trimmed;
}

export function normalizeUserProfile(
  raw: unknown,
  fallbackId?: string
): UserProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id =
    typeof obj.id === 'string' && obj.id.trim().length > 0
      ? obj.id.trim().slice(0, 128)
      : fallbackId?.trim() || '';
  if (!id) return null;

  const rawNick = typeof obj.nickname === 'string' ? obj.nickname.trim() : '';
  const nickname = (rawNick || translate('common.nodeDefault')).slice(0, PROFILE_NICKNAME_MAX);
  const username = sanitizeStoredUsername(obj.username);
  const nostrPubkey =
    typeof obj.nostrPubkey === 'string' && /^[a-f0-9]{64}$/i.test(obj.nostrPubkey.trim())
      ? obj.nostrPubkey.trim().toLowerCase()
      : undefined;
  const bio = typeof obj.bio === 'string' ? obj.bio.slice(0, PROFILE_BIO_MAX) : '';
  const avatar = sanitizeAvatarDataUrl(obj.avatar);
  const updatedAt =
    typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) && obj.updatedAt > 0
      ? Math.floor(obj.updatedAt)
      : Date.now();

  return {
    id,
    nickname,
    username,
    nostrPubkey,
    bio,
    avatar,
    updatedAt,
  };
}

export function buildProfileFromIdentity(identity: LocalIdentity): UserProfile {
  return {
    id: identity.fingerprint,
    nickname: (identity.alias.trim() || translate('profile.defaultUser')).slice(
      0,
      PROFILE_NICKNAME_MAX
    ),
    username: sanitizeStoredUsername(identity.username),
    nostrPubkey: identity.nostrPubkey,
    bio: (identity.bio || '').slice(0, PROFILE_BIO_MAX),
    avatar: sanitizeAvatarDataUrl(identity.avatarDataUrl),
    updatedAt: identity.createdAt || Date.now(),
  };
}

export function buildProfileFromContact(contact: PeerContact): UserProfile {
  return {
    id: contact.id,
    nickname: (contact.name.trim() || translate('profile.defaultPeerName')).slice(
      0,
      PROFILE_NICKNAME_MAX
    ),
    username: sanitizeStoredUsername(contact.username),
    nostrPubkey: contact.nostrPubkey,
    bio: (contact.bio || '').slice(0, PROFILE_BIO_MAX),
    avatar: sanitizeAvatarDataUrl(contact.avatarDataUrl),
    updatedAt: contact.lastSeen || contact.createdAt || 0,
  };
}

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(translate('profile.imageDecodeError')));
    };
    img.src = objectUrl;
  });
}

function renderSquareCanvas(img: HTMLImageElement, dimension: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = dimension;
  canvas.height = dimension;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error(translate('profile.canvasUnavailable'));
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
  const sx = Math.max(0, Math.floor(((img.naturalWidth || img.width) - side) / 2));
  const sy = Math.max(0, Math.floor(((img.naturalHeight || img.height) - side) / 2));
  ctx.drawImage(img, sx, sy, side, side, 0, 0, dimension, dimension);
  return canvas;
}

/**
 * Compresses an uploaded image file via an offscreen <canvas> into a centered 160x160
 * WebP (or JPEG fallback) Data URL strictly under 38 KB for fast P2P sync and lean storage.
 */
export async function compressProfileAvatar(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error(translate('profile.selectImageFile'));
  }
  if (file.size > 15 * 1024 * 1024) {
    throw new Error(translate('profile.fileTooLarge'));
  }

  const img = await loadImageElement(file);
  const dimensions = [AVATAR_TARGET_SIZE, 128, 96];
  const qualitySteps = [0.84, 0.74, 0.64, 0.54, 0.44, 0.34, 0.25];

  let smallestCandidate = '';

  for (const dim of dimensions) {
    const canvas = renderSquareCanvas(img, dim);

    // Prefer WebP if supported by current WebView / browser engine
    const probeWebp = canvas.toDataURL('image/webp', 0.8);
    const formats: Array<'image/webp' | 'image/jpeg'> = probeWebp.startsWith('data:image/webp')
      ? ['image/webp', 'image/jpeg']
      : ['image/jpeg'];

    for (const mime of formats) {
      for (const quality of qualitySteps) {
        const dataUrl = canvas.toDataURL(mime, quality);
        if (!smallestCandidate || dataUrl.length < smallestCandidate.length) {
          smallestCandidate = dataUrl;
        }
        if (dataUrl.length <= AVATAR_MAX_DATA_URL_BYTES) {
          return dataUrl;
        }
      }
    }
  }

  if (smallestCandidate && smallestCandidate.length <= AVATAR_MAX_DATA_URL_BYTES) {
    return smallestCandidate;
  }

  throw new Error(translate('profile.compressTooLarge'));
}

class ProfileManagerSingleton {
  private ownProfile: UserProfile | null = null;
  private peerProfiles: Record<string, UserProfile> = {};
  private listeners = new Set<ProfileListener>();

  constructor() {
    this.hydrateFromStorage();
  }

  private hydrateFromStorage(): void {
    const rawOwn = safeReadJson<unknown>(OWN_PROFILE_STORAGE_KEY);
    const parsedOwn = normalizeUserProfile(rawOwn);
    if (parsedOwn) {
      this.ownProfile = parsedOwn;
    }

    const rawPeers = safeReadJson<unknown>(PEER_PROFILES_STORAGE_KEY);
    if (rawPeers && typeof rawPeers === 'object') {
      const next: Record<string, UserProfile> = {};
      for (const [peerId, val] of Object.entries(rawPeers as Record<string, unknown>)) {
        const normalized = normalizeUserProfile(val, peerId);
        if (normalized) {
          next[normalized.id] = normalized;
        }
      }
      this.peerProfiles = next;
    }
  }

  private notify(): void {
    const snapshot = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snapshot));
  }

  public getSnapshot(): ProfileStoreSnapshot {
    return {
      ownProfile: this.ownProfile,
      peerProfiles: { ...this.peerProfiles },
    };
  }

  public subscribe(listener: ProfileListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Ensures ownProfile is initialized and aligned with the active LocalIdentity fingerprint.
   */
  public syncOwnWithIdentity(identity: LocalIdentity): UserProfile {
    if (this.ownProfile && this.ownProfile.id === identity.fingerprint) {
      if (identity.nostrPubkey && this.ownProfile.nostrPubkey !== identity.nostrPubkey) {
        const updated: UserProfile = {
          ...this.ownProfile,
          nostrPubkey: identity.nostrPubkey,
        };
        this.ownProfile = updated;
        safeWriteJson(OWN_PROFILE_STORAGE_KEY, updated);
        this.notify();
        return updated;
      }
      return this.ownProfile;
    }

    const initial = buildProfileFromIdentity(identity);
    this.ownProfile = initial;
    safeWriteJson(OWN_PROFILE_STORAGE_KEY, initial);
    this.notify();
    return initial;
  }

  public getOwnProfile(): UserProfile | null {
    return this.ownProfile;
  }

  public saveOwnProfile(
    identityId: string,
    patch: {
      nickname: string;
      username?: string;
      nostrPubkey?: string;
      bio: string;
      avatar: string | null;
    }
  ): UserProfile {
    const cleanUsername =
      patch.username !== undefined
        ? sanitizeStoredUsername(patch.username)
        : this.ownProfile?.username;
    const next: UserProfile = {
      id: identityId,
      nickname: (patch.nickname.trim() || translate('profile.defaultUser')).slice(
        0,
        PROFILE_NICKNAME_MAX
      ),
      username: cleanUsername,
      nostrPubkey: patch.nostrPubkey ?? this.ownProfile?.nostrPubkey,
      bio: patch.bio.slice(0, PROFILE_BIO_MAX),
      avatar: sanitizeAvatarDataUrl(patch.avatar, AVATAR_MAX_DATA_URL_BYTES),
      updatedAt: Date.now(),
    };
    this.ownProfile = next;
    safeWriteJson(OWN_PROFILE_STORAGE_KEY, next);
    this.notify();
    return next;
  }

  public getPeerProfile(peerId: string): UserProfile | null {
    return this.peerProfiles[peerId] || null;
  }

  /**
   * Resolves version conflicts by timestamp: updates cached peer profile ONLY if
   * incoming.updatedAt is strictly newer than the stored profile (or no profile cached yet).
   */
  public upsertPeerProfile(
    incomingRaw: unknown,
    fallbackPeerId?: string
  ): { updated: boolean; profile: UserProfile | null } {
    const incoming = normalizeUserProfile(incomingRaw, fallbackPeerId);
    if (!incoming) {
      return { updated: false, profile: null };
    }

    const existing = this.peerProfiles[incoming.id];
    if (existing && incoming.updatedAt <= existing.updatedAt) {
      return { updated: false, profile: existing };
    }

    this.peerProfiles = {
      ...this.peerProfiles,
      [incoming.id]: incoming,
    };
    safeWriteJson(PEER_PROFILES_STORAGE_KEY, this.peerProfiles);
    this.notify();
    return { updated: true, profile: incoming };
  }

  /**
   * Seeds missing offline peer cache entries from IndexedDB contacts without overwriting
   * newer synced profiles already present in localStorage.
   */
  public seedPeerProfilesFromContacts(contacts: PeerContact[]): void {
    let changed = false;
    const next = { ...this.peerProfiles };

    for (const contact of contacts) {
      if (!next[contact.id]) {
        next[contact.id] = buildProfileFromContact(contact);
        changed = true;
      }
    }

    if (changed) {
      this.peerProfiles = next;
      safeWriteJson(PEER_PROFILES_STORAGE_KEY, next);
      this.notify();
    }
  }

  public removePeerProfile(peerId: string): void {
    if (!this.peerProfiles[peerId]) return;
    const next = { ...this.peerProfiles };
    delete next[peerId];
    this.peerProfiles = next;
    safeWriteJson(PEER_PROFILES_STORAGE_KEY, next);
    this.notify();
  }

  public clearAll(): void {
    this.ownProfile = null;
    this.peerProfiles = {};
    safeRemoveKey(OWN_PROFILE_STORAGE_KEY);
    safeRemoveKey(PEER_PROFILES_STORAGE_KEY);
    this.notify();
  }
}

export const profileManager = new ProfileManagerSingleton();
