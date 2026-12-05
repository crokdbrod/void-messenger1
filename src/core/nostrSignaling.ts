import * as nip19 from 'nostr-tools/nip19';
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools/pure';
import { translate } from '../i18n';
import type { DirectoryUserRecord, LocalIdentity, RelayStatus, UserProfile } from '../types/messenger';
import { bytesToHex, decryptText, deriveRoomKey, encryptText, hashRoomTag } from './crypto';
import {
  normalizeUsernameInput,
  PROFILE_BIO_MAX,
  PROFILE_NICKNAME_MAX,
  sanitizeAvatarDataUrl,
  USERNAME_REGEX,
} from './profileManager';

// Standard kind: 1 note universally accepted and indexed on #t and #p across public Nostr relays
const SIGNAL_EVENT_KIND = 1;
// NIP-01 replaceable profile metadata event (kind: 0) indexed by #t: ["void-user:<username>"]
const PROFILE_METADATA_EVENT_KIND = 0;
export const USER_TAG_PREFIX = 'void-user:';
export const DIRECT_SIGNAL_TAG = 'void-direct-p2p';
const DIRECTORY_LOCAL_CACHE_KEY = 'void_nostr_dir_cache_v2';
const DIRECTORY_BROADCAST_CHANNEL = 'void_nostr_directory_v2';
const DIRECT_INBOX_BROADCAST_CHANNEL = 'void_nostr_direct_inbox_v1';
const PERSISTENT_NOSTR_KEY_STORAGE = 'void_nostr_identity_v1';
const CONTENT_PREFIX = 'void1:';

const DEFAULT_FALLBACK_RELAYS = [
  'wss://relay.primal.net',
  'wss://relay.snort.social',
  'wss://relay.nostr.band',
  'wss://nostr.wine',
];

export function normalizeNostrPubkey(pubkeyOrNpub: string): string | null {
  const trimmed = pubkeyOrNpub.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (/^[0-9a-f]{64}$/.test(lower)) {
    return lower;
  }
  if (lower.startsWith('npub1')) {
    try {
      const decoded = nip19.decode(lower);
      if (decoded.type === 'npub' && typeof decoded.data === 'string' && /^[0-9a-f]{64}$/.test(decoded.data)) {
        return decoded.data.toLowerCase();
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function pubkeyToNpub(pubkey: string): string | undefined {
  const hex = normalizeNostrPubkey(pubkey);
  if (!hex) return undefined;
  try {
    return nip19.npubEncode(hex);
  } catch {
    return undefined;
  }
}

export function buildDirectPubkeyRoomSecret(pubkeyA: string, pubkeyB: string): string {
  const a = pubkeyA.trim().toLowerCase();
  const b = pubkeyB.trim().toLowerCase();
  const sorted = a < b ? [a, b] : [b, a];
  return `void-direct-pair:${sorted[0]}:${sorted[1]}`;
}

function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) return null;
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export interface PersistentNostrIdentity {
  secretKey: Uint8Array;
  pubkey: string;
}

let cachedPersistentIdentity: PersistentNostrIdentity | null = null;

export function getOrCreatePersistentNostrIdentity(): PersistentNostrIdentity {
  if (cachedPersistentIdentity) return cachedPersistentIdentity;

  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(PERSISTENT_NOSTR_KEY_STORAGE);
      if (raw) {
        const parsed = JSON.parse(raw) as { skHex?: string };
        if (parsed?.skHex) {
          const sk = hexToBytes(parsed.skHex);
          if (sk) {
            cachedPersistentIdentity = { secretKey: sk, pubkey: getPublicKey(sk) };
            return cachedPersistentIdentity;
          }
        }
      }
    }
  } catch {
    // Fallback to generating a fresh keypair
  }

  const secretKey = generateSecretKey();
  const pubkey = getPublicKey(secretKey);
  cachedPersistentIdentity = { secretKey, pubkey };

  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(
        PERSISTENT_NOSTR_KEY_STORAGE,
        JSON.stringify({ skHex: bytesToHex(secretKey), pubkey })
      );
    }
  } catch {
    // Ignore storage quota error
  }

  return cachedPersistentIdentity;
}

export function clearPersistentNostrIdentity(): void {
  cachedPersistentIdentity = null;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(PERSISTENT_NOSTR_KEY_STORAGE);
    }
  } catch {
    // Ignore storage error
  }
}

export interface NostrSignalEnvelope {
  kind: 'presence' | 'offer' | 'answer' | 'ice';
  nostrPubkey: string;
  targetPubkey?: string;
  senderFingerprint: string;
  alias: string;
  ecdhPublicJwk: JsonWebKey;
  sdp?: string;
  candidates?: RTCIceCandidateInit[];
  nonce: string;
  ts: number;
}

interface NostrSignalingCallbacks {
  onRelayStatuses: (statuses: RelayStatus[]) => void;
  onSignal: (envelope: NostrSignalEnvelope, eventId: string) => void;
  onError?: (msg: string) => void;
}

interface SignedNostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

export class NostrRoomSignaler {
  private sockets: Map<string, WebSocket> = new Map();
  private statusMap: Map<string, RelayStatus> = new Map();
  private seenIds: Set<string> = new Set();
  private latestFrame: { id: string; frame: string } | null = null;
  private relayCooldownUntil: Map<string, number> = new Map();
  private roomKey: CryptoKey | null = null;
  private roomTag = '';
  private secretKey: Uint8Array;
  public readonly myPubkey: string;
  private localChannel: BroadcastChannel | null = null;
  private closed = false;
  private subIdRoom = `vrm_${Math.random().toString(36).slice(2, 9)}`;
  private subIdDirect = `vdr_${Math.random().toString(36).slice(2, 9)}`;

  constructor(
    private relays: string[],
    private roomSecret: string,
    private identity: LocalIdentity,
    private callbacks: NostrSignalingCallbacks,
    persistentSecretKey?: Uint8Array,
    private extraTags: string[] = []
  ) {
    this.secretKey = persistentSecretKey || generateSecretKey();
    this.myPubkey = getPublicKey(this.secretKey);
  }

  async connect(): Promise<void> {
    this.roomKey = await deriveRoomKey(this.roomSecret);
    this.roomTag = await hashRoomTag(this.roomSecret);

    // Local BroadcastChannel mirrors encrypted signaling for same-device multi-tab testing
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this.localChannel = new BroadcastChannel(`void_nostr_room_${this.roomTag}`);
        this.localChannel.onmessage = (ev) => {
          const data = ev.data as { id?: string; pubkey?: string; content?: string } | undefined;
          if (data?.id && data?.content && data.pubkey !== this.myPubkey) {
            void this.handleIncomingEncrypted(data.id, data.pubkey || '', data.content);
          }
        };
      } catch {
        this.localChannel = null;
      }
    }

    const activeRelays = Array.from(
      new Set(
        this.relays
          .map((r) => r.trim())
          .filter((r) => r.startsWith('wss://') || r.startsWith('ws://'))
      )
    );

    if (activeRelays.length === 0) {
      this.callbacks.onError?.(translate('errors.nostrEmptyRelaysSettings'));
      return;
    }

    for (const url of activeRelays) {
      this.statusMap.set(url, { url, state: 'connecting', acceptedCount: 0 });
      this.openRelay(url);
    }
    this.emitStatuses();

    // Wait briefly (up to 1.5s) for at least one relay to open before returning
    await new Promise<void>((resolve) => {
      const start = Date.now();
      const check = () => {
        if (this.closed) {
          resolve();
          return;
        }
        const hasOpen = Array.from(this.statusMap.values()).some((s) => s.state === 'open');
        if (hasOpen || Date.now() - start >= 1500) {
          resolve();
          return;
        }
        window.setTimeout(check, 100);
      };
      check();
    });
  }

  private openRelay(url: string): void {
    if (this.closed) return;
    try {
      const ws = new WebSocket(url);
      this.sockets.set(url, ws);

      ws.onopen = () => {
        if (this.closed) {
          ws.close();
          return;
        }
        const prev = this.statusMap.get(url);
        this.statusMap.set(url, {
          url,
          state: 'open',
          acceptedCount: prev?.acceptedCount || 0,
        });
        this.emitStatuses();

        const since = Math.floor(Date.now() / 1000) - 120;

        // Subscribe to room hashtag #t
        ws.send(
          JSON.stringify([
            'REQ',
            this.subIdRoom,
            {
              kinds: [SIGNAL_EVENT_KIND],
              '#t': [this.roomTag],
              since,
              limit: 50,
            },
          ])
        );

        // Subscribe directly to events targeting our pubkey #p
        ws.send(
          JSON.stringify([
            'REQ',
            this.subIdDirect,
            {
              kinds: [SIGNAL_EVENT_KIND],
              '#p': [this.myPubkey],
              since,
              limit: 30,
            },
          ])
        );

        // Flush only the single latest frame after a brief delay to avoid relay rate-limit bursts
        const snapshot = this.latestFrame;
        if (snapshot) {
          window.setTimeout(() => {
            if (this.closed || ws.readyState !== WebSocket.OPEN) return;
            if (this.latestFrame?.id !== snapshot.id) return;
            const cooldown = this.relayCooldownUntil.get(url) || 0;
            if (Date.now() < cooldown) return;
            try {
              ws.send(snapshot.frame);
            } catch {
              // Ignore transient send failure
            }
          }, 250);
        }
      };

      ws.onmessage = (event) => {
        if (this.closed || typeof event.data !== 'string') return;
        try {
          const parsed = JSON.parse(event.data) as unknown[];
          if (!Array.isArray(parsed) || parsed.length < 2) return;

          const msgType = parsed[0];
          if (msgType === 'EVENT' && parsed[2]) {
            const ev = parsed[2] as Partial<SignedNostrEvent>;
            if (
              ev.id &&
              ev.content &&
              ev.pubkey &&
              ev.kind === SIGNAL_EVENT_KIND &&
              ev.pubkey !== this.myPubkey
            ) {
              void this.handleIncomingEncrypted(ev.id, ev.pubkey, ev.content);
            }
          } else if (msgType === 'OK') {
            const accepted = Boolean(parsed[2]);
            const reason = typeof parsed[3] === 'string' ? parsed[3] : '';
            if (!accepted && /rate[- ]?limit|slow|too fast/i.test(reason)) {
              this.relayCooldownUntil.set(url, Date.now() + 20_000);
            }
            const current = this.statusMap.get(url);
            if (current) {
              this.statusMap.set(url, {
                ...current,
                acceptedCount: accepted
                  ? (current.acceptedCount || 0) + 1
                  : current.acceptedCount || 0,
                lastError: accepted ? undefined : reason || translate('errors.nostrRejectedRelay'),
              });
              this.emitStatuses();
            }
          } else if (msgType === 'NOTICE' && typeof parsed[1] === 'string') {
            if (/rate[- ]?limit|slow|too fast/i.test(parsed[1])) {
              this.relayCooldownUntil.set(url, Date.now() + 20_000);
            }
            const current = this.statusMap.get(url);
            if (current) {
              this.statusMap.set(url, { ...current, lastError: parsed[1] });
              this.emitStatuses();
            }
          }
        } catch {
          // Ignore malformed relay messages
        }
      };

      ws.onerror = () => {
        if (this.closed) return;
        const prev = this.statusMap.get(url);
        this.statusMap.set(url, {
          url,
          state: 'error',
          acceptedCount: prev?.acceptedCount || 0,
          lastError: translate('errors.nostrWsError'),
        });
        this.emitStatuses();
      };

      ws.onclose = () => {
        if (this.closed) return;
        const prev = this.statusMap.get(url);
        if (prev?.state !== 'error') {
          this.statusMap.set(url, {
            url,
            state: 'closed',
            acceptedCount: prev?.acceptedCount || 0,
            lastError: prev?.lastError,
          });
          this.emitStatuses();
        }
      };
    } catch {
      this.statusMap.set(url, {
        url,
        state: 'error',
        lastError: translate('errors.nostrOpenSocketError'),
      });
      this.emitStatuses();
    }
  }

  private async handleIncomingEncrypted(
    eventId: string,
    senderPubkey: string,
    rawContent: string
  ): Promise<void> {
    if (this.closed || !this.roomKey) return;
    if (this.seenIds.has(eventId)) return;
    if (!rawContent.startsWith(CONTENT_PREFIX)) return;

    this.seenIds.add(eventId);

    try {
      const jsonBody = rawContent.slice(CONTENT_PREFIX.length);
      const parsed = JSON.parse(jsonBody) as { iv?: string; ct?: string };
      if (!parsed.iv || !parsed.ct) return;

      const plaintext = await decryptText(this.roomKey, parsed.iv, parsed.ct);
      const envelope = JSON.parse(plaintext) as NostrSignalEnvelope;

      if (!envelope || envelope.nostrPubkey === this.myPubkey) {
        return;
      }

      // Drop stale events older than 120 seconds
      if (Date.now() - envelope.ts > 120_000) {
        return;
      }

      // Drop targeted events meant for another peer
      if (envelope.targetPubkey && envelope.targetPubkey !== this.myPubkey) {
        return;
      }

      // Ensure nostrPubkey matches event pubkey when available
      if (senderPubkey && envelope.nostrPubkey && senderPubkey !== envelope.nostrPubkey) {
        return;
      }

      this.callbacks.onSignal(envelope, eventId);
    } catch {
      // Different room secret or unrelated kind:1 note — safely ignore
    }
  }

  async publish(
    kind: NostrSignalEnvelope['kind'],
    options?: { sdp?: string; targetPubkey?: string; candidates?: RTCIceCandidateInit[] }
  ): Promise<void> {
    if (this.closed || !this.roomKey) return;

    const envelope: NostrSignalEnvelope = {
      kind,
      nostrPubkey: this.myPubkey,
      targetPubkey: options?.targetPubkey,
      senderFingerprint: this.identity.fingerprint,
      alias: this.identity.alias,
      ecdhPublicJwk: this.identity.ecdhPublicJwk,
      sdp: options?.sdp,
      candidates: options?.candidates,
      nonce: crypto.randomUUID(),
      ts: Date.now(),
    };

    const encrypted = await encryptText(this.roomKey, JSON.stringify(envelope));
    const content = `${CONTENT_PREFIX}${JSON.stringify({
      iv: encrypted.iv,
      ct: encrypted.ciphertext,
    })}`;

    const nowSec = Math.floor(Date.now() / 1000);
    const tags: string[][] = [
      ['t', this.roomTag],
      ['expiration', String(nowSec + 180)],
    ];
    for (const extraTag of this.extraTags) {
      if (extraTag) {
        tags.push(['t', extraTag]);
      }
    }
    if (options?.targetPubkey) {
      tags.push(['p', options.targetPubkey]);
    }

    const signedEvent = finalizeEvent(
      {
        kind: SIGNAL_EVENT_KIND,
        created_at: nowSec,
        tags,
        content,
      },
      this.secretKey
    ) as SignedNostrEvent;

    this.seenIds.add(signedEvent.id);

    // Local same-device multi-tab mirror
    this.localChannel?.postMessage({
      id: signedEvent.id,
      pubkey: this.myPubkey,
      content,
    });

    if (
      this.extraTags.includes(DIRECT_SIGNAL_TAG) &&
      options?.targetPubkey &&
      typeof BroadcastChannel !== 'undefined'
    ) {
      try {
        const directCh = new BroadcastChannel(DIRECT_INBOX_BROADCAST_CHANNEL);
        directCh.postMessage({
          id: signedEvent.id,
          pubkey: this.myPubkey,
          targetPubkey: options.targetPubkey,
          content,
        });
        directCh.close();
      } catch {
        // Ignore BroadcastChannel unavailability
      }
    }

    const frame = JSON.stringify(['EVENT', signedEvent]);

    // Retain only the single latest SDP/presence frame (never overwrite it with trickle ICE bursts)
    if (kind !== 'ice') {
      this.latestFrame = { id: signedEvent.id, frame };
    }

    const now = Date.now();
    for (const [url, ws] of this.sockets.entries()) {
      if (ws.readyState === WebSocket.OPEN) {
        const cooldown = this.relayCooldownUntil.get(url) || 0;
        if (now < cooldown) continue;
        try {
          ws.send(frame);
        } catch {
          // Ignore individual socket failure
        }
      }
    }
  }

  public clearPendingFrame(): void {
    this.latestFrame = null;
  }

  private emitStatuses(): void {
    this.callbacks.onRelayStatuses(Array.from(this.statusMap.values()));
  }

  close(): void {
    this.closed = true;
    this.latestFrame = null;
    this.relayCooldownUntil.clear();
    for (const ws of this.sockets.values()) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(['CLOSE', this.subIdRoom]));
          ws.send(JSON.stringify(['CLOSE', this.subIdDirect]));
        }
        ws.close();
      } catch {
        // Ignore close error
      }
    }
    this.sockets.clear();
    this.localChannel?.close();
    this.localChannel = null;
  }
}

// ==================== NOSTR KIND:0 USERNAME DIRECTORY ====================

interface Kind0ProfileMetadataWire {
  name?: string;
  display_name?: string;
  about?: string;
  picture?: string;
  username?: string;
  void_username?: string;
  void_fingerprint?: string;
  updated_at?: number;
}

interface ParsedUsernameEvent {
  record: DirectoryUserRecord;
  createdAtSec: number;
  eventId: string;
}

function readLocalDirectoryCache(): Record<string, ParsedUsernameEvent[]> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(DIRECTORY_LOCAL_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, ParsedUsernameEvent[]>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalDirectoryEntry(entry: ParsedUsernameEvent): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const cache = readLocalDirectoryCache();
    const pubkeyLower = entry.record.pubkey.toLowerCase();

    // Since kind:0 is replaceable per pubkey, remove this pubkey from any other username bucket
    for (const key of Object.keys(cache)) {
      if (key !== entry.record.username && Array.isArray(cache[key])) {
        const filtered = cache[key].filter((item) => item.record.pubkey.toLowerCase() !== pubkeyLower);
        if (filtered.length === 0) {
          delete cache[key];
        } else {
          cache[key] = filtered;
        }
      }
    }

    const list = Array.isArray(cache[entry.record.username]) ? [...cache[entry.record.username]] : [];
    const idx = list.findIndex((r) => r.record.pubkey.toLowerCase() === pubkeyLower);
    if (idx >= 0) {
      if (entry.createdAtSec >= list[idx].createdAtSec) {
        list[idx] = entry;
      }
    } else {
      list.push(entry);
    }
    cache[entry.record.username] = list.slice(0, 12);
    window.localStorage.setItem(DIRECTORY_LOCAL_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore localStorage restrictions
  }
}

function removePubkeyFromLocalDirectoryCache(pubkey: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const cache = readLocalDirectoryCache();
    const pubkeyLower = pubkey.toLowerCase();
    let changed = false;
    for (const key of Object.keys(cache)) {
      if (!Array.isArray(cache[key])) continue;
      const filtered = cache[key].filter((item) => item.record.pubkey.toLowerCase() !== pubkeyLower);
      if (filtered.length !== cache[key].length) {
        changed = true;
        if (filtered.length === 0) {
          delete cache[key];
        } else {
          cache[key] = filtered;
        }
      }
    }
    if (changed) {
      window.localStorage.setItem(DIRECTORY_LOCAL_CACHE_KEY, JSON.stringify(cache));
    }
  } catch {
    // Ignore localStorage restrictions
  }
}

function parseKind0UsernameEvent(
  ev: Partial<SignedNostrEvent>,
  expectedUsername: string
): ParsedUsernameEvent | null {
  if (!ev || !ev.id || !ev.pubkey || !ev.sig || typeof ev.content !== 'string') return null;
  if (ev.kind !== PROFILE_METADATA_EVENT_KIND) return null;

  const expectedTag = `${USER_TAG_PREFIX}${expectedUsername}`;
  const hasMatchingTag =
    Array.isArray(ev.tags) &&
    ev.tags.some(
      (tag) =>
        Array.isArray(tag) &&
        tag.length >= 2 &&
        tag[0] === 't' &&
        typeof tag[1] === 'string' &&
        tag[1].trim().toLowerCase() === expectedTag
    );

  if (!hasMatchingTag) return null;

  try {
    const valid = verifyEvent(ev as Parameters<typeof verifyEvent>[0]);
    if (!valid) return null;
  } catch {
    return null;
  }

  let parsed: Kind0ProfileMetadataWire = {};
  try {
    const json = JSON.parse(ev.content) as Kind0ProfileMetadataWire;
    if (json && typeof json === 'object') {
      parsed = json;
    }
  } catch {
    // Allow minimal kind:0 JSON fallback as long as signature & #t tag are valid
  }

  const declaredUsername = parsed.void_username || parsed.username;
  if (declaredUsername) {
    const cleanDeclared = normalizeUsernameInput(declaredUsername);
    if (cleanDeclared && cleanDeclared !== expectedUsername) {
      return null;
    }
  }

  const pubkeyLower = ev.pubkey.toLowerCase();
  const createdAtSec =
    typeof ev.created_at === 'number' && Number.isFinite(ev.created_at) && ev.created_at > 0
      ? Math.floor(ev.created_at)
      : Math.floor(Date.now() / 1000);
  const createdMs = createdAtSec * 1000;
  const updatedAt =
    typeof parsed.updated_at === 'number' && Number.isFinite(parsed.updated_at) && parsed.updated_at > 0
      ? Math.floor(parsed.updated_at)
      : createdMs;

  const rawNickname =
    (typeof parsed.display_name === 'string' && parsed.display_name.trim()) ||
    (typeof parsed.name === 'string' && parsed.name.trim()) ||
    expectedUsername;

  const record: DirectoryUserRecord = {
    pubkey: pubkeyLower,
    npub: pubkeyToNpub(pubkeyLower),
    fingerprint:
      typeof parsed.void_fingerprint === 'string' && parsed.void_fingerprint.trim()
        ? parsed.void_fingerprint.trim().slice(0, 128)
        : undefined,
    username: expectedUsername,
    nickname: rawNickname.slice(0, PROFILE_NICKNAME_MAX),
    bio: typeof parsed.about === 'string' ? parsed.about.slice(0, PROFILE_BIO_MAX) : '',
    avatar: sanitizeAvatarDataUrl(parsed.picture),
    updatedAt,
    firstClaimedAt: createdMs,
  };

  return {
    record,
    createdAtSec,
    eventId: ev.id,
  };
}

function getActiveRelays(relays?: string[]): string[] {
  const source = relays && relays.length > 0 ? relays : DEFAULT_FALLBACK_RELAYS;
  return Array.from(
    new Set(
      source
        .map((r) => r.trim())
        .filter((r) => r.startsWith('wss://') || r.startsWith('ws://'))
    )
  );
}

async function queryUsernameProfileEvents(
  username: string,
  relays?: string[],
  timeoutMs = 3800
): Promise<ParsedUsernameEvent[]> {
  const clean = normalizeUsernameInput(username);
  if (!USERNAME_REGEX.test(clean)) return [];

  const userTag = `${USER_TAG_PREFIX}${clean}`;
  const collectedByPubkey = new Map<string, ParsedUsernameEvent>();
  const seenEventIds = new Set<string>();

  const upsertEvent = (entry: ParsedUsernameEvent) => {
    const key = entry.record.pubkey.toLowerCase();
    const prev = collectedByPubkey.get(key);
    if (
      !prev ||
      entry.createdAtSec > prev.createdAtSec ||
      (entry.createdAtSec === prev.createdAtSec && entry.eventId > prev.eventId)
    ) {
      collectedByPubkey.set(key, entry);
    }
  };

  // Seed with local same-device cache for instant same-device testing
  const localCache = readLocalDirectoryCache();
  if (Array.isArray(localCache[clean])) {
    for (const entry of localCache[clean]) {
      if (entry?.record?.pubkey && entry.record.username === clean) {
        upsertEvent({
          ...entry,
          record: {
            ...entry.record,
            npub: entry.record.npub || pubkeyToNpub(entry.record.pubkey),
          },
        });
      }
    }
  }

  const activeRelays = getActiveRelays(relays);
  if (activeRelays.length === 0) {
    return Array.from(collectedByPubkey.values());
  }

  await new Promise<void>((resolve) => {
    let remaining = activeRelays.length;
    let settled = false;
    const sockets: WebSocket[] = [];

    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      for (const ws of sockets) {
        try {
          ws.close();
        } catch {
          // Ignore close error
        }
      }
      resolve();
    };

    const doneOne = () => {
      remaining -= 1;
      if (remaining <= 0) {
        finish();
      }
    };

    const timer = window.setTimeout(finish, timeoutMs);

    for (const url of activeRelays) {
      try {
        const ws = new WebSocket(url);
        sockets.push(ws);
        const subId = `vusr_${Math.random().toString(36).slice(2, 8)}`;
        let done = false;
        const settleRelay = () => {
          if (done) return;
          done = true;
          doneOne();
        };

        ws.onopen = () => {
          if (settled) {
            ws.close();
            return;
          }
          try {
            ws.send(
              JSON.stringify([
                'REQ',
                subId,
                {
                  kinds: [PROFILE_METADATA_EVENT_KIND],
                  '#t': [userTag],
                  limit: 25,
                },
              ])
            );
          } catch {
            settleRelay();
          }
        };

        ws.onmessage = (event) => {
          if (settled || typeof event.data !== 'string') return;
          try {
            const parsed = JSON.parse(event.data) as unknown[];
            if (!Array.isArray(parsed) || parsed.length < 2) return;
            if (parsed[0] === 'EVENT' && parsed[2]) {
              const ev = parsed[2] as Partial<SignedNostrEvent>;
              if (ev.id && !seenEventIds.has(ev.id)) {
                seenEventIds.add(ev.id);
                const parsedEntry = parseKind0UsernameEvent(ev, clean);
                if (parsedEntry) {
                  upsertEvent(parsedEntry);
                }
              }
            } else if (parsed[0] === 'EOSE' && parsed[1] === subId) {
              try {
                ws.send(JSON.stringify(['CLOSE', subId]));
              } catch {
                // Ignore
              }
              settleRelay();
            }
          } catch {
            // Ignore malformed relay frame
          }
        };

        ws.onerror = () => settleRelay();
        ws.onclose = () => settleRelay();
      } catch {
        doneOne();
      }
    }
  });

  return Array.from(collectedByPubkey.values());
}

function pickLatestUsernameEvent(entries: ParsedUsernameEvent[]): ParsedUsernameEvent | null {
  if (entries.length === 0) return null;
  let latest = entries[0];
  for (let i = 1; i < entries.length; i++) {
    const candidate = entries[i];
    if (
      candidate.createdAtSec > latest.createdAtSec ||
      (candidate.createdAtSec === latest.createdAtSec &&
        candidate.record.updatedAt > latest.record.updatedAt) ||
      (candidate.createdAtSec === latest.createdAtSec &&
        candidate.record.updatedAt === latest.record.updatedAt &&
        candidate.eventId > latest.eventId)
    ) {
      latest = candidate;
    }
  }
  return latest;
}

async function publishEventToRelays(
  signedEvent: SignedNostrEvent,
  relays?: string[],
  timeoutMs = 3400
): Promise<number> {
  const activeRelays = getActiveRelays(relays);
  if (activeRelays.length === 0) return 0;

  let acceptedRelays = 0;
  const frame = JSON.stringify(['EVENT', signedEvent]);

  await new Promise<void>((resolve) => {
    let remaining = activeRelays.length;
    let settled = false;
    const sockets: WebSocket[] = [];

    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      for (const ws of sockets) {
        try {
          ws.close();
        } catch {
          // Ignore
        }
      }
      resolve();
    };

    const doneOne = () => {
      remaining -= 1;
      if (remaining <= 0) finish();
    };

    const timer = window.setTimeout(finish, timeoutMs);

    for (const url of activeRelays) {
      try {
        const ws = new WebSocket(url);
        sockets.push(ws);
        let handled = false;
        const settleRelay = () => {
          if (handled) return;
          handled = true;
          doneOne();
        };

        ws.onopen = () => {
          if (settled) {
            ws.close();
            return;
          }
          try {
            ws.send(frame);
          } catch {
            settleRelay();
          }
        };

        ws.onmessage = (event) => {
          if (settled || typeof event.data !== 'string') return;
          try {
            const parsed = JSON.parse(event.data) as unknown[];
            if (parsed[0] === 'OK' && parsed[1] === signedEvent.id) {
              if (Boolean(parsed[2])) {
                acceptedRelays += 1;
              }
              settleRelay();
            }
          } catch {
            // Ignore
          }
        };

        ws.onerror = () => settleRelay();
        ws.onclose = () => settleRelay();
      } catch {
        doneOne();
      }
    }
  });

  return acceptedRelays;
}

/**
 * Looks up a VOID user by @username via NIP-01 kind:0 events filtered by #t: ["void-user:<username>"].
 * Returns the most recent valid kind:0 profile record (including hex pubkey and npub).
 */
export async function lookupUserByUsername(
  username: string,
  relays?: string[]
): Promise<DirectoryUserRecord | null> {
  const clean = normalizeUsernameInput(username);
  if (!USERNAME_REGEX.test(clean)) {
    return null;
  }

  const entries = await queryUsernameProfileEvents(clean, relays);
  const latest = pickLatestUsernameEvent(entries);
  if (!latest) return null;

  writeLocalDirectoryEntry(latest);
  return latest.record;
}

export interface PublishUsernameResult {
  ok: boolean;
  conflict?: boolean;
  ownerPubkey?: string;
  acceptedRelays?: number;
  error?: string;
}

/**
 * Checks username uniqueness across connected Nostr relays (kind: 0 with #t: ["void-user:<username>"]).
 * If taken by another pubkey, blocks saving and returns a conflict error.
 * If available, publishes a replaceable NIP-01 kind:0 metadata event with tag ["t", "void-user:<username>"].
 */
export async function publishUsernameDirectory(
  profile: UserProfile,
  relays?: string[]
): Promise<PublishUsernameResult> {
  const clean = normalizeUsernameInput(profile.username || '');
  if (!USERNAME_REGEX.test(clean)) {
    return { ok: false, error: translate('profile.usernameInvalidFormat') };
  }

  const nostrId = getOrCreatePersistentNostrIdentity();
  const myPubkeyLower = nostrId.pubkey.toLowerCase();

  const existingEntries = await queryUsernameProfileEvents(clean, relays, 3500);
  const conflicting = existingEntries.find(
    (entry) => entry.record.pubkey.toLowerCase() !== myPubkeyLower
  );

  if (conflicting) {
    return {
      ok: false,
      conflict: true,
      ownerPubkey: conflicting.record.pubkey,
      error: translate('profile.usernameTaken'),
    };
  }

  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const userTag = `${USER_TAG_PREFIX}${clean}`;

  const metadata: Kind0ProfileMetadataWire = {
    name: profile.nickname,
    display_name: profile.nickname,
    about: profile.bio || '',
    username: clean,
    void_username: clean,
    void_fingerprint: profile.id,
    updated_at: profile.updatedAt || nowMs,
  };
  if (profile.avatar && profile.avatar.length <= 16_000) {
    metadata.picture = profile.avatar;
  }

  const signedEvent = finalizeEvent(
    {
      kind: PROFILE_METADATA_EVENT_KIND,
      created_at: nowSec,
      tags: [['t', userTag]],
      content: JSON.stringify(metadata),
    },
    nostrId.secretKey
  ) as SignedNostrEvent;

  const localEntry: ParsedUsernameEvent = {
    record: {
      pubkey: myPubkeyLower,
      npub: pubkeyToNpub(myPubkeyLower),
      fingerprint: profile.id,
      username: clean,
      nickname: profile.nickname,
      bio: profile.bio,
      avatar: profile.avatar,
      updatedAt: metadata.updated_at || nowMs,
      firstClaimedAt: nowMs,
    },
    createdAtSec: nowSec,
    eventId: signedEvent.id,
  };
  writeLocalDirectoryEntry(localEntry);

  // Mirror immediately to same-device tabs via BroadcastChannel
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(DIRECTORY_BROADCAST_CHANNEL);
      ch.postMessage({ type: 'directory-update', entry: localEntry });
      ch.close();
    } catch {
      // Ignore BroadcastChannel unavailability
    }
  }

  const acceptedRelays = await publishEventToRelays(signedEvent, relays, 3400);
  return { ok: true, acceptedRelays };
}

/**
 * Releases the current user's @username on relays by publishing a replaceable kind:0
 * metadata event without the void-user:<username> tag.
 */
export async function clearUsernameFromNostrProfile(
  profile: UserProfile,
  relays?: string[]
): Promise<void> {
  const nostrId = getOrCreatePersistentNostrIdentity();
  const myPubkeyLower = nostrId.pubkey.toLowerCase();
  removePubkeyFromLocalDirectoryCache(myPubkeyLower);

  if (typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(DIRECTORY_BROADCAST_CHANNEL);
      ch.postMessage({ type: 'directory-clear', pubkey: myPubkeyLower });
      ch.close();
    } catch {
      // Ignore
    }
  }

  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const metadata: Kind0ProfileMetadataWire = {
    name: profile.nickname,
    display_name: profile.nickname,
    about: profile.bio || '',
    void_fingerprint: profile.id,
    updated_at: profile.updatedAt || nowMs,
  };
  if (profile.avatar && profile.avatar.length <= 16_000) {
    metadata.picture = profile.avatar;
  }

  const signedEvent = finalizeEvent(
    {
      kind: PROFILE_METADATA_EVENT_KIND,
      created_at: nowSec,
      tags: [],
      content: JSON.stringify(metadata),
    },
    nostrId.secretKey
  ) as SignedNostrEvent;

  await publishEventToRelays(signedEvent, relays, 2600);
}

// Keep local directory cache fresh across same-device tabs
if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
  try {
    const dirChannel = new BroadcastChannel(DIRECTORY_BROADCAST_CHANNEL);
    dirChannel.onmessage = (ev) => {
      const data = ev.data as
        | { type?: string; entry?: ParsedUsernameEvent; pubkey?: string }
        | undefined;
      if (data?.type === 'directory-update' && data.entry?.record?.username && data.entry?.record?.pubkey) {
        writeLocalDirectoryEntry(data.entry);
      } else if (data?.type === 'directory-clear' && data.pubkey) {
        removePubkeyFromLocalDirectoryCache(data.pubkey);
      }
    };
  } catch {
    // Ignore BroadcastChannel unavailability
  }
}

// ==================== DIRECT PUBKEY INBOX LISTENER ====================

export interface DirectNostrInboxCallbacks {
  onSignal: (directRoomSecret: string, senderPubkey: string, envelope: NostrSignalEnvelope) => void;
}

/**
 * Lightweight background listener subscribing to direct WebRTC signaling events targeting our
 * persistent Nostr pubkey (#p: [myPubkey], #t: ["void-direct-p2p"]), enabling incoming @username
 * P2P connections even when the recipient does not have ConnectModal open.
 */
export class DirectNostrInboxListener {
  private sockets = new Map<string, WebSocket>();
  private reconnectTimers = new Map<string, number>();
  private seenIds = new Set<string>();
  private keyCache = new Map<string, CryptoKey>();
  private localChannel: BroadcastChannel | null = null;
  private relays: string[] = [];
  private active = false;
  private subId = `vdi_${Math.random().toString(36).slice(2, 9)}`;

  constructor(private callbacks: DirectNostrInboxCallbacks) {}

  public start(relays: string[]): void {
    const normalized = getActiveRelays(relays);
    const sameRelays =
      this.active &&
      normalized.length === this.relays.length &&
      normalized.every((r, idx) => r === this.relays[idx]);
    if (sameRelays) return;

    this.stop();
    this.active = true;
    this.relays = normalized;

    const myPubkey = getOrCreatePersistentNostrIdentity().pubkey;

    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this.localChannel = new BroadcastChannel(DIRECT_INBOX_BROADCAST_CHANNEL);
        this.localChannel.onmessage = (ev) => {
          const data = ev.data as
            | { id?: string; pubkey?: string; targetPubkey?: string; content?: string }
            | undefined;
          if (
            data?.id &&
            data?.content &&
            data?.pubkey &&
            data.pubkey !== myPubkey &&
            (!data.targetPubkey || data.targetPubkey === myPubkey)
          ) {
            void this.handleIncoming(data.id, data.pubkey, data.content);
          }
        };
      } catch {
        this.localChannel = null;
      }
    }

    for (const url of this.relays) {
      this.openRelay(url);
    }
  }

  private openRelay(url: string): void {
    if (!this.active) return;
    const existing = this.sockets.get(url);
    if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const myPubkey = getOrCreatePersistentNostrIdentity().pubkey;
    try {
      const ws = new WebSocket(url);
      this.sockets.set(url, ws);

      ws.onopen = () => {
        if (!this.active) {
          ws.close();
          return;
        }
        const since = Math.floor(Date.now() / 1000) - 90;
        try {
          ws.send(
            JSON.stringify([
              'REQ',
              this.subId,
              {
                kinds: [SIGNAL_EVENT_KIND],
                '#p': [myPubkey],
                '#t': [DIRECT_SIGNAL_TAG],
                since,
                limit: 30,
              },
            ])
          );
        } catch {
          // Ignore transient send failure
        }
      };

      ws.onmessage = (event) => {
        if (!this.active || typeof event.data !== 'string') return;
        try {
          const parsed = JSON.parse(event.data) as unknown[];
          if (Array.isArray(parsed) && parsed[0] === 'EVENT' && parsed[2]) {
            const ev = parsed[2] as Partial<SignedNostrEvent>;
            if (
              ev.id &&
              ev.pubkey &&
              ev.content &&
              ev.kind === SIGNAL_EVENT_KIND &&
              ev.pubkey !== myPubkey
            ) {
              void this.handleIncoming(ev.id, ev.pubkey, ev.content);
            }
          }
        } catch {
          // Ignore malformed relay frame
        }
      };

      const scheduleReconnect = () => {
        if (!this.active) return;
        this.sockets.delete(url);
        if (this.reconnectTimers.has(url)) return;
        const timer = window.setTimeout(() => {
          this.reconnectTimers.delete(url);
          if (this.active) {
            this.openRelay(url);
          }
        }, 8000);
        this.reconnectTimers.set(url, timer);
      };

      ws.onerror = scheduleReconnect;
      ws.onclose = scheduleReconnect;
    } catch {
      // Ignore relay socket constructor failure
    }
  }

  private async getRoomKey(directRoomSecret: string): Promise<CryptoKey> {
    let key = this.keyCache.get(directRoomSecret);
    if (!key) {
      key = await deriveRoomKey(directRoomSecret);
      this.keyCache.set(directRoomSecret, key);
    }
    return key;
  }

  private async handleIncoming(
    eventId: string,
    senderPubkey: string,
    rawContent: string
  ): Promise<void> {
    if (!this.active) return;
    if (this.seenIds.has(eventId)) return;
    if (!rawContent.startsWith(CONTENT_PREFIX)) return;

    this.seenIds.add(eventId);
    if (this.seenIds.size > 500) {
      const oldest = this.seenIds.values().next().value;
      if (oldest) this.seenIds.delete(oldest);
    }

    const myPubkey = getOrCreatePersistentNostrIdentity().pubkey;
    const directRoomSecret = buildDirectPubkeyRoomSecret(myPubkey, senderPubkey);

    try {
      const jsonBody = rawContent.slice(CONTENT_PREFIX.length);
      const parsed = JSON.parse(jsonBody) as { iv?: string; ct?: string };
      if (!parsed.iv || !parsed.ct) return;

      const roomKey = await this.getRoomKey(directRoomSecret);
      const plaintext = await decryptText(roomKey, parsed.iv, parsed.ct);
      const envelope = JSON.parse(plaintext) as NostrSignalEnvelope;

      if (!envelope || envelope.nostrPubkey === myPubkey) return;
      if (Date.now() - envelope.ts > 120_000) return;
      if (envelope.targetPubkey && envelope.targetPubkey !== myPubkey) return;
      if (senderPubkey && envelope.nostrPubkey && senderPubkey !== envelope.nostrPubkey) return;

      this.callbacks.onSignal(directRoomSecret, senderPubkey, envelope);
    } catch {
      // Unrelated encrypted event or mismatched room key — safely ignore
    }
  }

  public async publishDirect(
    directRoomSecret: string,
    targetPubkey: string,
    kind: NostrSignalEnvelope['kind'],
    identity: LocalIdentity,
    options?: { sdp?: string; candidates?: RTCIceCandidateInit[] }
  ): Promise<void> {
    if (!this.active) return;

    const nostrId = getOrCreatePersistentNostrIdentity();
    const roomKey = await this.getRoomKey(directRoomSecret);
    const roomTag = await hashRoomTag(directRoomSecret);

    const envelope: NostrSignalEnvelope = {
      kind,
      nostrPubkey: nostrId.pubkey,
      targetPubkey,
      senderFingerprint: identity.fingerprint,
      alias: identity.alias,
      ecdhPublicJwk: identity.ecdhPublicJwk,
      sdp: options?.sdp,
      candidates: options?.candidates,
      nonce: crypto.randomUUID(),
      ts: Date.now(),
    };

    const encrypted = await encryptText(roomKey, JSON.stringify(envelope));
    const content = `${CONTENT_PREFIX}${JSON.stringify({
      iv: encrypted.iv,
      ct: encrypted.ciphertext,
    })}`;

    const nowSec = Math.floor(Date.now() / 1000);
    const signedEvent = finalizeEvent(
      {
        kind: SIGNAL_EVENT_KIND,
        created_at: nowSec,
        tags: [
          ['t', roomTag],
          ['t', DIRECT_SIGNAL_TAG],
          ['p', targetPubkey],
          ['expiration', String(nowSec + 180)],
        ],
        content,
      },
      nostrId.secretKey
    ) as SignedNostrEvent;

    this.seenIds.add(signedEvent.id);

    // Mirror to both the direct room channel (so caller's NostrRoomSignaler receives it on same device)
    // and the direct inbox channel
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        const roomCh = new BroadcastChannel(`void_nostr_room_${roomTag}`);
        roomCh.postMessage({ id: signedEvent.id, pubkey: nostrId.pubkey, content });
        roomCh.close();
      } catch {
        // Ignore
      }
      try {
        this.localChannel?.postMessage({
          id: signedEvent.id,
          pubkey: nostrId.pubkey,
          targetPubkey,
          content,
        });
      } catch {
        // Ignore
      }
    }

    const frame = JSON.stringify(['EVENT', signedEvent]);
    for (const ws of this.sockets.values()) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(frame);
        } catch {
          // Ignore individual socket failure
        }
      }
    }
  }

  public stop(): void {
    this.active = false;
    for (const timer of this.reconnectTimers.values()) {
      window.clearTimeout(timer);
    }
    this.reconnectTimers.clear();
    for (const ws of this.sockets.values()) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(['CLOSE', this.subId]));
        }
        ws.close();
      } catch {
        // Ignore
      }
    }
    this.sockets.clear();
    this.localChannel?.close();
    this.localChannel = null;
  }
}

