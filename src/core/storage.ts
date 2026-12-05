import { translate } from '../i18n';
import type {
  ChatMessage,
  DeliveryState,
  LocalIdentity,
  NetworkSettings,
  PeerContact,
  StorageSummary,
} from '../types/messenger';
import { computeIdentitySafetyCode } from './crypto';
import { DEFAULT_STUN_SERVERS, mergeStunServers } from './iceConfig';
import { getLocale } from './localeStore';

const DB_NAME = 'kordon_p2p_messenger_db';
const DB_VERSION = 1;

export const DEFAULT_NETWORK_SETTINGS: NetworkSettings = {
  id: 'network',
  stunServers: [...DEFAULT_STUN_SERVERS],
  turnServer: {
    enabled: false,
    urls: '',
    username: '',
    credential: '',
  },
  nostrRelays: [
    'wss://relay.primal.net',
    'wss://relay.snort.social',
    'wss://relay.nostr.band',
    'wss://nos.lol',
  ],
  preferIpv6: true,
  theme: 'dark',
  soundEnabled: true,
  desktopNotifications: false,
  compactMessages: false,
  language: 'ru',
};

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('identity')) {
        db.createObjectStore('identity', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('contacts')) {
        db.createObjectStore('contacts', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('messages')) {
        const msgStore = db.createObjectStore('messages', { keyPath: 'id' });
        msgStore.createIndex('by_peer', 'peerId', { unique: false });
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'id' });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error(translate('errors.idbOpenFailed')));
  });

  return dbPromise;
}

function txRequest<T>(
  storeName: string,
  mode: IDBTransactionMode,
  executor: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        const request = executor(store);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      })
  );
}

export async function loadIdentity(): Promise<LocalIdentity | null> {
  const res = await txRequest<Partial<LocalIdentity> | undefined>('identity', 'readonly', (s) =>
    s.get('primary')
  );
  if (!res || !res.ecdhPublicJwk || !res.ecdhPrivateJwk || !res.fingerprint) {
    return null;
  }
  const shortSafetyCode =
    res.shortSafetyCode || (await computeIdentitySafetyCode(res.ecdhPublicJwk));
  return {
    id: 'primary',
    alias: res.alias || translate('common.nodeDefault'),
    username: res.username,
    nostrPubkey: res.nostrPubkey,
    bio: res.bio ?? '',
    avatarDataUrl: res.avatarDataUrl ?? null,
    fingerprint: res.fingerprint,
    shortSafetyCode,
    ecdhPublicJwk: res.ecdhPublicJwk,
    ecdhPrivateJwk: res.ecdhPrivateJwk,
    createdAt: res.createdAt || Date.now(),
  };
}

export async function saveIdentity(identity: LocalIdentity): Promise<void> {
  await txRequest('identity', 'readwrite', (s) => s.put(identity));
}

const CONTACT_PAIRS_STORAGE_KEY = 'void_approved_contact_pairs_v1';

export interface StoredContactPair {
  peerId: string;
  peerPubkey: string;
  username?: string;
  name: string;
  pairSecret: string;
  updatedAt: number;
}

export function loadStoredContactPairs(): Record<string, StoredContactPair> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(CONTACT_PAIRS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, StoredContactPair>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, StoredContactPair> = {};
    for (const [key, entry] of Object.entries(parsed)) {
      if (entry && typeof entry.pairSecret === 'string' && entry.pairSecret.length >= 8) {
        out[key] = entry;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveStoredContactPair(pair: StoredContactPair): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const map = loadStoredContactPairs();
    map[pair.peerId] = pair;
    window.localStorage.setItem(CONTACT_PAIRS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export function removeStoredContactPair(peerId: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const map = loadStoredContactPairs();
    if (map[peerId]) {
      delete map[peerId];
      window.localStorage.setItem(CONTACT_PAIRS_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage errors
  }
}

export function clearStoredContactPairs(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(CONTACT_PAIRS_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

function recoverLegacyPeerMetadata(): {
  byPeerId: Map<string, { nostrPubkey?: string; username?: string }>;
  byUsername: Map<string, { nostrPubkey?: string }>;
} {
  const byPeerId = new Map<string, { nostrPubkey?: string; username?: string }>();
  const byUsername = new Map<string, { nostrPubkey?: string }>();
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { byPeerId, byUsername };
    }
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (!key) continue;
      if (key.includes('profile')) {
        const raw = window.localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw) as Record<string, { id?: string; nostrPubkey?: string; username?: string }>;
        if (parsed && typeof parsed === 'object') {
          for (const [entryKey, val] of Object.entries(parsed)) {
            const pid = val?.id || entryKey;
            if (pid && (val?.nostrPubkey || val?.username)) {
              byPeerId.set(pid, {
                nostrPubkey: val.nostrPubkey,
                username: val.username,
              });
            }
          }
        }
      } else if (key === 'void_nostr_dir_cache_v2') {
        const raw = window.localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw) as Record<
          string,
          Array<{ record?: { pubkey?: string; fingerprint?: string; username?: string } }>
        >;
        if (parsed && typeof parsed === 'object') {
          for (const [uname, entries] of Object.entries(parsed)) {
            if (!Array.isArray(entries) || entries.length === 0) continue;
            const latest = entries[entries.length - 1]?.record;
            if (latest?.pubkey) {
              byUsername.set(uname.toLowerCase(), { nostrPubkey: latest.pubkey });
              if (latest.fingerprint) {
                byPeerId.set(latest.fingerprint, {
                  nostrPubkey: latest.pubkey,
                  username: latest.username || uname,
                });
              }
            }
          }
        }
      }
    }
  } catch {
    // Ignore localStorage parse errors
  }
  return { byPeerId, byUsername };
}

export async function loadSettings(): Promise<NetworkSettings> {
  const res = await txRequest<Partial<NetworkSettings> | undefined>('settings', 'readonly', (s) =>
    s.get('network')
  );
  if (!res) {
    return {
      ...DEFAULT_NETWORK_SETTINGS,
      language: getLocale(),
    };
  }

  const savedRelays = Array.isArray(res.nostrRelays) ? res.nostrRelays : [];
  const filteredRelays = savedRelays.filter((r) => r !== 'wss://nostr.wine');
  const nostrRelays =
    filteredRelays.length > 0 ? filteredRelays : [...DEFAULT_NETWORK_SETTINGS.nostrRelays];

  const mergedStuns = mergeStunServers(res.stunServers);

  return {
    ...DEFAULT_NETWORK_SETTINGS,
    ...res,
    stunServers: mergedStuns,
    nostrRelays,
    language: res.language || getLocale(),
    turnServer: {
      ...DEFAULT_NETWORK_SETTINGS.turnServer,
      ...(res.turnServer || {}),
    },
  };
}

export async function saveSettings(settings: NetworkSettings): Promise<void> {
  const normalized: NetworkSettings = {
    ...settings,
    stunServers: mergeStunServers(settings.stunServers),
    nostrRelays:
      Array.isArray(settings.nostrRelays) && settings.nostrRelays.length > 0
        ? settings.nostrRelays
        : [...DEFAULT_NETWORK_SETTINGS.nostrRelays],
  };
  await txRequest('settings', 'readwrite', (s) => s.put(normalized));
}

export async function loadContacts(): Promise<PeerContact[]> {
  const list = await txRequest<Array<Partial<PeerContact>>>('contacts', 'readonly', (s) =>
    s.getAll()
  );
  const storedPairs = loadStoredContactPairs();
  const legacy = recoverLegacyPeerMetadata();
  const toMigrate: PeerContact[] = [];

  const contacts = (list || [])
    .map((c) => {
      const id = c.id || '';
      const storedPair = id ? storedPairs[id] : undefined;
      const fromProfile = id ? legacy.byPeerId.get(id) : undefined;
      const resolvedUsername =
        c.username || storedPair?.username || fromProfile?.username;
      const fromUsername = resolvedUsername
        ? legacy.byUsername.get(resolvedUsername.toLowerCase())
        : undefined;
      const resolvedPubkey =
        c.nostrPubkey ||
        storedPair?.peerPubkey ||
        fromProfile?.nostrPubkey ||
        fromUsername?.nostrPubkey;

      const normalized: PeerContact = {
        id,
        name: c.name || translate('common.peer'),
        username: resolvedUsername,
        nostrPubkey: resolvedPubkey,
        pairSecret: c.pairSecret || storedPair?.pairSecret,
        bio: c.bio || '',
        avatarDataUrl: c.avatarDataUrl ?? null,
        fingerprint: c.fingerprint || id,
        ecdhPublicJwk: c.ecdhPublicJwk ?? null,
        safetyNumber: c.safetyNumber ?? null,
        safetyVerified: Boolean(c.safetyVerified),
        roomCode: c.roomCode,
        autoReconnect: c.autoReconnect !== false,
        lastMessagePreview: c.lastMessagePreview,
        lastSystemEvent: c.lastSystemEvent ?? null,
        lastMessageAt: c.lastMessageAt,
        unreadCount: typeof c.unreadCount === 'number' ? c.unreadCount : 0,
        createdAt: c.createdAt || Date.now(),
        lastSeen: c.lastSeen || Date.now(),
      };

      if (id && !c.nostrPubkey && resolvedPubkey) {
        toMigrate.push(normalized);
      }

      return normalized;
    })
    .filter((c) => Boolean(c.id))
    .sort((a, b) => (b.lastMessageAt || b.lastSeen) - (a.lastMessageAt || a.lastSeen));

  if (toMigrate.length > 0) {
    void Promise.all(toMigrate.map((item) => saveContact(item))).catch(() => {});
  }

  return contacts;
}

export async function saveContact(contact: PeerContact): Promise<void> {
  const normalized: PeerContact = {
    ...contact,
    autoReconnect: contact.autoReconnect !== false,
  };
  await txRequest('contacts', 'readwrite', (s) => s.put(normalized));
  if (normalized.pairSecret) {
    saveStoredContactPair({
      peerId: normalized.id,
      peerPubkey: normalized.nostrPubkey || '',
      username: normalized.username,
      name: normalized.name,
      pairSecret: normalized.pairSecret,
      updatedAt: Date.now(),
    });
  }
}

export async function deleteContact(contactId: string): Promise<void> {
  removeStoredContactPair(contactId);
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['contacts', 'messages'], 'readwrite');
    tx.objectStore('contacts').delete(contactId);
    const msgStore = tx.objectStore('messages');
    const idx = msgStore.index('by_peer');
    const cursorReq = idx.openCursor(IDBKeyRange.only(contactId));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadMessagesForPeer(peerId: string): Promise<ChatMessage[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('messages', 'readonly');
    const idx = tx.objectStore('messages').index('by_peer');
    const req = idx.getAll(IDBKeyRange.only(peerId));
    req.onsuccess = () => {
      const msgs = (req.result as ChatMessage[]) || [];
      msgs.sort((a, b) => a.timestamp - b.timestamp);
      resolve(msgs);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveMessage(message: ChatMessage): Promise<void> {
  const cleanMsg: ChatMessage = message.file
    ? {
        ...message,
        file: {
          ...message.file,
          blobUrl: undefined,
        },
      }
    : message;
  await txRequest('messages', 'readwrite', (s) => s.put(cleanMsg));
}

export async function updateMessageDelivery(
  messageId: string,
  deliveryState: DeliveryState
): Promise<void> {
  const existing = await txRequest<ChatMessage | undefined>('messages', 'readonly', (s) =>
    s.get(messageId)
  );
  if (!existing) return;
  await txRequest('messages', 'readwrite', (s) =>
    s.put({
      ...existing,
      deliveryState,
    })
  );
}

export async function getQueuedMessagesForPeer(peerId: string): Promise<ChatMessage[]> {
  const all = await loadMessagesForPeer(peerId);
  return all.filter((m) => m.direction === 'out' && m.kind === 'text' && m.deliveryState === 'queued');
}

export async function getStorageSummary(): Promise<StorageSummary> {
  const [identity, contacts, allMessages, settings] = await Promise.all([
    loadIdentity(),
    loadContacts(),
    txRequest<ChatMessage[]>('messages', 'readonly', (s) => s.getAll()),
    loadSettings(),
  ]);
  const messages = allMessages || [];
  const queuedCount = messages.filter((m) => m.deliveryState === 'queued').length;
  const serialized = JSON.stringify({ identity, contacts, messages, settings });
  return {
    contactsCount: contacts.length,
    messagesCount: messages.length,
    queuedCount,
    estimatedBytes: new Blob([serialized]).size,
  };
}

export async function exportLocalBackup(): Promise<string> {
  const [identity, contacts, settings] = await Promise.all([
    loadIdentity(),
    loadContacts(),
    loadSettings(),
  ]);
  const allMessages = await txRequest<ChatMessage[]>('messages', 'readonly', (s) => s.getAll());
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      app: 'VOID P2P',
      identity: identity
        ? {
            alias: identity.alias,
            bio: identity.bio,
            fingerprint: identity.fingerprint,
            shortSafetyCode: identity.shortSafetyCode,
            createdAt: identity.createdAt,
          }
        : null,
      contacts,
      messages: allMessages,
      settings,
    },
    null,
    2
  );
}

export async function clearAllLocalData(): Promise<void> {
  clearStoredContactPairs();
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['identity', 'contacts', 'messages', 'settings'], 'readwrite');
    tx.objectStore('identity').clear();
    tx.objectStore('contacts').clear();
    tx.objectStore('messages').clear();
    tx.objectStore('settings').clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}